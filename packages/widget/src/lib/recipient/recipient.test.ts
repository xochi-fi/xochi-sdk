import {
  ContractFunctionRevertedError,
  decodeFunctionData,
  encodeAbiParameters,
  encodeErrorResult,
  encodeFunctionResult,
  getAddress,
  hexToBytes,
  namehash,
  parseAbi,
  toCoinType,
  toFunctionSelector,
  zeroAddress,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import { describe, expect, it, vi } from "vitest";
import {
  buildRegisterStealthMetaAddressTx,
  canReplaceStealthRegistration,
  classifyRecipientInput,
  LOOKUP_DEADLINE_MS,
  lookupStealthMetaAddress,
  readStealthRegistration,
  resolvePrimaryName,
  resolveRecipient,
  type RecipientDeps,
} from "./index.js";

// Public Ethereum mainnet observations for the three name systems; the ids are
// recorded NameNFT computeId answers, the oracle for the local namehash. The zk.money
// and stealth fixtures use synthetic responses so no deposit address is retained.
const VITALIK = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045";
const OTHER = "0x1111111111111111111111111111111111111111";
const GNS = "0x9D51D507BC7264d4fE8Ad1cf7Fe191933A0a81d6";
const WNS = "0x0000000000696760E15f265e828DB644A0c242EB";
const REGISTRY = "0x6538E6bf4B0eBd30A8Ea093027Ac2422ce5d6538";
const nameRecords = [
  {
    contract: GNS,
    name: "gns.gwei",
    id: 29558010102677948599324270051375619357276711655655310617651344598630127157602n,
    address: "0xbBBCe157ecBB945b1F92Af88413b911910C727c8",
  },
  {
    contract: WNS,
    name: "eth.wei",
    id: 106523438880615555301029329028938868906491242375480103341320355885783007042321n,
    address: "0xD24C9bd55ed078806894104Df1D95E955C7419ae",
  },
] as const;
const META_BYTES =
  "0x0378e5ded02b8d6dd3613cce1ae68138aeab4bb41da113e01fc92c5b6a735e7a6102b41dfecfb89ce7052c0feb6077aab98e5242d98ae1449ac33a39003647e2deef";
const META = `st:eth:${META_BYTES}`;
// Same keys, spending and viewing swapped: valid, but not this wallet's.
const OTHER_META = `st:eth:0x${META_BYTES.slice(68)}${META_BYTES.slice(2, 68)}`;

function resolverError(data: Hex): ContractFunctionRevertedError {
  const abi = parseAbi(["error ResolverError(bytes)"]);
  return new ContractFunctionRevertedError({
    abi,
    functionName: "resolveWithGateways",
    data: encodeErrorResult({ abi, args: [data] }),
  });
}

// A hand-written ENS Universal Resolver behind an EIP-1193 `request`, so ENS
// names run through viem's real getEnsAddress, revert decoding and CCIP-read.
// TODO(recorded fixtures): replace with JSON-RPC recordings of the real UR for
// on-chain .eth, CCIP .eth/.id (success, 404, gateway error), DNS, expired
// .wei/.gwei and unregistered names, served by the same `request` seam, plus
// `ccipRequest` recordings; keep them beside this file under __fixtures__/.
const UR = "0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe";
const GATEWAY = "https://gateway.test/{sender}/{data}.json";
const urAbi = parseAbi([
  "function resolveWithGateways(bytes name, bytes data, string[] gateways) view returns (bytes, address)",
  "function gatewayCallback(bytes response, bytes extraData) view returns (bytes, address)",
  "error ResolverNotFound(bytes name)",
  "error OffchainLookup(address sender, string[] urls, bytes callData, bytes4 callbackFunction, bytes extraData)",
]);
const addrAbi = parseAbi([
  "function addr(bytes32 node) view returns (address)",
  "function addr(bytes32 node, uint256 coinType) view returns (bytes)",
]);
const BASE_COIN = toCoinType(8453);

/** On-chain ENS records by name, then coin type ("60" is the default address). */
type EnsRecords = Readonly<Record<string, Readonly<Record<string, Address>>>>;
const ENS: EnsRecords = {
  "vitalik.eth": { "60": VITALIK },
  "sub.vitalik.eth": { "60": VITALIK },
};
// Answered through OffchainLookup; the gateway stub decides the address.
const GATEWAY_NAMES = new Set(["pay.fkey.id", "pay.fkey.eth"]);

function dnsDecode(packet: Hex): string {
  const bytes = hexToBytes(packet);
  const labels: string[] = [];
  for (let i = 0; bytes[i]; i += bytes[i]! + 1) {
    labels.push(new TextDecoder().decode(bytes.slice(i + 1, i + 1 + bytes[i]!)));
  }
  return labels.join(".");
}

function urRevert(data: Hex): never {
  throw Object.assign(new Error("execution reverted"), { code: 3, data });
}

// addr(node) returns an ABI address; addr(node, coinType) returns raw bytes.
function encodeAnswer(inner: Hex, address: Address): Hex {
  const { args } = decodeFunctionData({ abi: addrAbi, data: inner });
  return encodeAbiParameters([{ type: args.length === 2 ? "bytes" : "address" }], [address]);
}

type Fixture = {
  readonly meta?: Hex;
  readonly calls?: string[];
  readonly offline?: boolean;
  /** The registry read never answers. */
  readonly stall?: boolean;
  /** zk.money forward lookups (a separate resolver read through viem's action). */
  readonly forward?: PublicClient["getEnsAddress"];
  readonly ens?: EnsRecords;
  /** The ENS forward call never answers. */
  readonly stallEns?: (release: () => void) => void;
  /** WNS/GNS token ids that are minted but no longer resolve. */
  readonly expired?: readonly bigint[];
  /** Current primary names returned by the NameNFT reverse records. */
  readonly reverseRegistry?: Partial<Record<"gns" | "wns", string>>;
};

function client(fixture: Fixture = {}): PublicClient {
  const { calls } = fixture;
  const records = fixture.ens ?? ENS;
  const forward: PublicClient["getEnsAddress"] = async ({ name, strict }) => {
    calls?.push(`ens:${name}`);
    expect(strict).toBe(true);
    if (name === "alice.zk.money") return "0x0000000000000000000000000000000000000001";
    if (name.endsWith(".zk.money")) throw resolverError("0x9a66e130");
    return null;
  };
  const request = async ({ method, params }: { method: string; params: unknown }) => {
    if (method !== "eth_call") throw new Error(`Unexpected RPC ${method}`);
    const [{ to, data }] = params as [{ to: Address; data: Hex }];
    expect(to.toLowerCase()).toBe(UR.toLowerCase());
    const call = decodeFunctionData({ abi: urAbi, data });
    if (call.functionName === "gatewayCallback") {
      return encodeFunctionResult({
        abi: urAbi,
        functionName: "resolveWithGateways",
        result: [call.args[0], zeroAddress],
      });
    }
    if (call.functionName !== "resolveWithGateways") throw new Error("Unexpected UR call");
    const [packet, inner] = call.args;
    const name = dnsDecode(packet);
    const { args } = decodeFunctionData({ abi: addrAbi, data: inner });
    const coinType = args.length === 2 ? args[1] : 60n;
    calls?.push(coinType === 60n ? `ens:${name}` : `ens:${name}:${coinType}`);
    if (fixture.stallEns) await new Promise<void>((release) => fixture.stallEns?.(release));
    if (GATEWAY_NAMES.has(name)) {
      urRevert(
        encodeErrorResult({
          abi: urAbi,
          errorName: "OffchainLookup",
          args: [UR, [GATEWAY], inner, toFunctionSelector(urAbi[1]), packet],
        }),
      );
    }
    const record = records[name];
    if (!record) {
      urRevert(encodeErrorResult({ abi: urAbi, errorName: "ResolverNotFound", args: [packet] }));
    }
    const address = record[coinType.toString()];
    return encodeFunctionResult({
      abi: urAbi,
      functionName: "resolveWithGateways",
      result: [address ? encodeAnswer(inner, address) : "0x", zeroAddress],
    });
  };
  const actions = {
    request,
    getEnsAddress: fixture.forward ?? forward,
    async getEnsName({ address }: { address: Address }) {
      calls?.push("reverse");
      return address === VITALIK ? "vitalik.eth" : null;
    },
    async readContract({
      address,
      functionName,
      args,
    }: {
      address: Address;
      functionName: string;
      args: readonly unknown[];
    }) {
      calls?.push(functionName);
      switch (functionName) {
        case "resolve":
          return (
            nameRecords.find((record) => record.contract === address && record.id === args[0])
              ?.address ?? zeroAddress
          );
        case "ownerOf":
          if (fixture.offline) throw new Error("Synthetic RPC detail");
          if (fixture.expired?.includes(args[0] as bigint)) return VITALIK;
          throw tokenDoesNotExist();
        case "reverseResolve":
          return address === GNS
            ? (fixture.reverseRegistry?.gns ?? "")
            : (fixture.reverseRegistry?.wns ?? "");
        case "stealthMetaAddressOf":
          expect(address).toBe(REGISTRY);
          if (fixture.offline) throw new Error("Synthetic RPC detail");
          if (fixture.stall) return new Promise(() => {});
          expect(args[1]).toBe(1n);
          return args[0] === VITALIK ? (fixture.meta ?? "0x") : "0x";
        default:
          throw new Error(`Unexpected contract read ${functionName}`);
      }
    },
  };
  return actions as unknown as PublicClient;
}

function tokenDoesNotExist(): ContractFunctionRevertedError {
  const abi = parseAbi(["error TokenDoesNotExist()"]);
  return new ContractFunctionRevertedError({
    abi,
    functionName: "ownerOf",
    data: encodeErrorResult({ abi }),
  });
}

/** A gateway that mints a fresh address per query, like per-lookup stealth names. */
function mintingGateway(minted: Address[] = []) {
  return {
    minted,
    ccipRequest: async ({ data, urls }: { data: Hex; urls: readonly string[] }) => {
      expect(urls).toEqual([GATEWAY]);
      const address = getAddress(`0x${(minted.length + 1).toString(16).padStart(40, "a")}`);
      minted.push(address);
      return encodeAnswer(data, address);
    },
  };
}

function deps(
  mainnet: Fixture = {},
  base?: Fixture,
  arbitrum?: Fixture,
  gateway?: RecipientDeps["ccipRequest"],
): RecipientDeps {
  const others = new Map<number, PublicClient>();
  if (base) others.set(8453, client(base));
  if (arbitrum) others.set(42161, client(arbitrum));
  return {
    mainnetClient: client(mainnet),
    clientFor: (chainId) => others.get(chainId),
    ...(gateway && { ccipRequest: gateway }),
  };
}

describe("recipient resolution", () => {
  it.each([
    [" 0x123 ", "address"],
    ["SUB.vitalik.ETH", "ens"],
    ["GNS.GWEI", "gns"],
    ["ETH.WEI", "wns"],
    ["@alice", "zkmoney"],
    ["alice.zk.money", "zkmoney"],
    ["https://zk.money/@alice", "zkmoney"],
    ["wallet.zk.money/@alice/", "zkmoney"],
    ["0xabc", "address"],
    // No destination (Public, Stealth): a bare word is not a recipient.
    ["alice", "unknown"],
    ["memory-rocky", "unknown"],
    ["two words", "unknown"],
    [META, "stealth_meta"],
    ["alice.com", "ens"],
    ["Pay.FKEY.id", "ens"],
    ["vitalik.eth.wei", "wns"],
  ])("classifies %s as %s", (input, kind) => {
    expect(classifyRecipientInput(input)).toBe(kind);
  });

  it.each([
    ["alice", "zkmoney", "zkmoney"],
    ["memory-rocky", "zkmoney", "zkmoney"],
    ["Memory-Rocky", "zkmoney", "zkmoney"],
    ["vitalik", "zkmoney", "zkmoney"],
    ["deadbeef", "zkmoney", "zkmoney"],
    ["d8da6bf26964af9d7eed9e03e53415d37aa9604g", "zkmoney", "zkmoney"],
    ["under_score", "zkmoney", "unknown"],
    ["two words", "zkmoney", "unknown"],
    ["vitalik", "ens", "ens"],
    ["memory-rocky", "ens", "ens"],
    ["two words", "ens", "unknown"],
    // An address pasted without 0x is never a bare word, in either case.
    ["d8da6bf26964af9d7eed9e03e53415d37aa96045", "zkmoney", "unknown"],
    ["D8DA6BF26964AF9D7EED9E03E53415D37AA96045", "zkmoney", "unknown"],
    ["d8da6bf26964af9d7eed9e03e53415d37aa96045ff", "zkmoney", "unknown"],
    ["d8da6bf26964af9d7eed9e03e53415d37aa96045", "ens", "unknown"],
  ] as const)("classifies the bare word %s on a %s destination as %s", (input, bareWord, kind) => {
    expect(classifyRecipientInput(input, bareWord)).toBe(kind);
  });

  it.each(["zkmoney", "ens"] as const)(
    "keeps every prefixed and dotted form on a %s destination",
    (bareWord) => {
      expect(classifyRecipientInput("@alice", bareWord)).toBe("zkmoney");
      expect(classifyRecipientInput("alice.zk.money", bareWord)).toBe("zkmoney");
      expect(classifyRecipientInput("alice.eth", bareWord)).toBe("ens");
      expect(classifyRecipientInput("alice.gwei", bareWord)).toBe("gns");
      expect(classifyRecipientInput("alice.wei", bareWord)).toBe("wns");
      expect(classifyRecipientInput(VITALIK, bareWord)).toBe("address");
      expect(classifyRecipientInput(META, bareWord)).toBe("stealth_meta");
    },
  );

  it("reads a bare word as <word>.eth on an ENS-named destination", async () => {
    const calls: string[] = [];
    expect(
      await resolveRecipient(" Vitalik ", deps({ calls }), undefined, undefined, "ens"),
    ).toMatchObject({ status: "resolved", recipient: { kind: "ens", name: "vitalik.eth" } });
    expect(calls[0]).toBe("ens:vitalik.eth");
  });

  it("never reads a bare word as a tag or a name without a destination", async () => {
    for (const bareWord of [undefined, "ens"] as const) {
      const calls: string[] = [];
      const result = await resolveRecipient(
        "memory-rocky",
        deps({ calls }),
        undefined,
        undefined,
        bareWord,
      );
      expect(result).not.toMatchObject({ recipient: { kind: "zkmoney" } });
      if (bareWord === undefined) {
        expect(result).toMatchObject({ status: "invalid" });
        expect(calls).toEqual([]);
      }
    }
  });

  it("checksums a pasted address and resolves its primary name", async () => {
    expect(await resolveRecipient(`  ${VITALIK.toLowerCase()}  `, deps())).toEqual({
      status: "resolved",
      recipient: { kind: "address", input: VITALIK, address: VITALIK, name: "vitalik.eth" },
    });
  });

  it("normalizes ENS subnames without reading an avatar", async () => {
    const calls: string[] = [];
    expect(await resolveRecipient("  SUB.Vitalik.ETH ", deps({ calls }))).toEqual({
      status: "resolved",
      recipient: {
        kind: "ens",
        input: "sub.vitalik.eth",
        address: VITALIK,
        name: "sub.vitalik.eth",
      },
    });
    expect(calls).toEqual(["ens:sub.vitalik.eth", "stealthMetaAddressOf"]);
  });

  it.each(nameRecords)("computes the %s token id locally", ({ name, id }) => {
    expect(BigInt(namehash(name))).toBe(id);
  });

  it.each([
    ["gns", nameRecords[0]],
    ["wns", nameRecords[1]],
  ] as const)("resolves a recorded %s name on mainnet", async (kind, { name, address }) => {
    const calls: string[] = [];
    expect(await resolveRecipient(name.toUpperCase(), deps({ calls }))).toEqual({
      status: "resolved",
      recipient: { kind, input: name, address, name },
    });
    expect(calls).toEqual(["resolve", "stealthMetaAddressOf"]);
  });

  it.each([
    "@ALICE",
    "ALICE",
    " alice ",
    "ALICE.zk.money",
    "https://zk.money/@ALICE",
    "zk.money/@alice",
  ])("checks the Shielded alias %s on zk.money", async (input) => {
    expect(await resolveRecipient(input, deps(), undefined, undefined, "zkmoney")).toEqual({
      status: "resolved",
      recipient: {
        kind: "zkmoney",
        input: "alice",
        name: "alice.zk.money",
        shieldedAlias: "alice",
      },
    });
  });

  it("parses a pasted stealth meta-address without RPC", async () => {
    const calls: string[] = [];
    expect(
      await resolveRecipient(` st:eth:0x${META_BYTES.slice(2).toUpperCase()} `, deps({ calls })),
    ).toEqual({
      status: "resolved",
      recipient: { kind: "stealth_meta", input: META, stealthMetaAddress: META },
    });
    expect(calls).toEqual([]);
  });

  it.each(["missing.eth", "@missing", "missing.gwei", "missing.wei"])(
    "reports missing %s",
    async (name) => {
      expect(await resolveRecipient(name, deps())).toMatchObject({ status: "not_found" });
    },
  );

  it.each(["zkmoney", "ens"] as const)("reports a missing bare word on %s", async (bareWord) => {
    expect(await resolveRecipient("missing", deps(), undefined, undefined, bareWord)).toMatchObject(
      { status: "not_found" },
    );
  });

  it.each([
    "",
    "two words",
    "d8da6bf26964af9d7eed9e03e53415d37aa96045",
    "0x123",
    zeroAddress,
    "a..eth",
    ".gwei",
    "st:eth:0xdead",
    "@!",
  ])("rejects invalid %s", async (input) => {
    const calls: string[] = [];
    expect(await resolveRecipient(input, deps({ calls }))).toMatchObject({ status: "invalid" });
    expect(calls).toEqual([]);
  });

  it("sends any dotted name outside .wei and .gwei to ENS", async () => {
    const calls: string[] = [];
    expect(await resolveRecipient("alice.example", deps({ calls }))).toMatchObject({
      status: "not_found",
    });
    expect(calls).toEqual(["ens:alice.example"]);
  });

  it("returns a bounded error for an unrelated CCIP-read failure", async () => {
    const forward = async () => {
      throw resolverError("0xdeadbeef");
    };
    expect(await resolveRecipient("@alice", deps({ forward }))).toEqual({
      status: "unavailable",
      reason: "Recipient lookup unavailable.",
    });
  });

  it("does not start a lookup if already cancelled", async () => {
    const calls: string[] = [];
    expect(
      await resolveRecipient("vitalik.eth", deps({ calls }), AbortSignal.abort("private detail")),
    ).toEqual({
      status: "unavailable",
      reason: "Recipient lookup cancelled.",
    });
    expect(calls).toEqual([]);
  });

  it("cancels pending RPC promptly and skips subsequent requests", async () => {
    const controller = new AbortController();
    const calls: string[] = [];
    let finish!: () => void;
    const stallEns = (release: () => void) => {
      finish = release;
    };
    const pending = resolveRecipient("vitalik.eth", deps({ calls, stallEns }), controller.signal);
    await vi.waitFor(() => expect(calls).toEqual(["ens:vitalik.eth"]));
    controller.abort();
    expect(await pending).toEqual({ status: "unavailable", reason: "Recipient lookup cancelled." });
    finish();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(calls).toEqual(["ens:vitalik.eth"]);
  });
});

describe("names beyond .eth", () => {
  it("uses ENS first for a verified account primary name", async () => {
    expect(await resolvePrimaryName(VITALIK, deps())).toEqual({
      name: "vitalik.eth",
      service: "ENS",
    });
  });

  it.each([
    ["GNS", "gns", nameRecords[0]],
    ["WNS", "wns", nameRecords[1]],
  ] as const)("uses a forward-verified %s primary name", async (service, kind, record) => {
    expect(
      await resolvePrimaryName(record.address, deps({ reverseRegistry: { [kind]: record.name } })),
    ).toEqual({ name: record.name, service });
  });

  it("shows no primary name when a reverse record points at another wallet", async () => {
    expect(
      await resolvePrimaryName(OTHER, deps({ reverseRegistry: { gns: nameRecords[0].name } })),
    ).toBeUndefined();
  });

  it("resolves a gateway name once; a fresh address has no stealth keys", async () => {
    const calls: string[] = [];
    const gateway = mintingGateway();
    const dependencies = deps(
      { calls, meta: META_BYTES },
      undefined,
      undefined,
      gateway.ccipRequest,
    );
    expect(await resolveRecipient("Pay.FKEY.id", dependencies)).toEqual({
      status: "resolved",
      recipient: {
        kind: "ens",
        input: "pay.fkey.id",
        name: "pay.fkey.id",
        address: gateway.minted[0],
        gatewayAddress: true,
      },
    });
    expect(gateway.minted).toHaveLength(1);
    expect(calls).toEqual(["ens:pay.fkey.id", "stealthMetaAddressOf"]);
  });

  it("gives a gateway name Stealth only through its address's registry entry", async () => {
    const calls: string[] = [];
    let queries = 0;
    const ccipRequest: RecipientDeps["ccipRequest"] = async ({ data }) => {
      queries += 1;
      return encodeAnswer(data, VITALIK);
    };
    expect(
      await resolveRecipient(
        "pay.fkey.id",
        deps({ calls, meta: META_BYTES }, undefined, undefined, ccipRequest),
      ),
    ).toEqual({
      status: "resolved",
      recipient: {
        kind: "ens",
        input: "pay.fkey.id",
        name: "pay.fkey.id",
        address: VITALIK,
        stealthMetaAddress: META,
        gatewayAddress: true,
      },
    });
    expect(queries).toBe(1);
    expect(calls).toEqual(["ens:pay.fkey.id", "stealthMetaAddressOf"]);
  });

  it("fails closed when a gateway name's registry read fails", async () => {
    const ccipRequest: RecipientDeps["ccipRequest"] = async ({ data }) =>
      encodeAnswer(data, VITALIK);
    expect(
      await resolveRecipient(
        "pay.fkey.id",
        deps({ offline: true }, undefined, undefined, ccipRequest),
      ),
    ).toEqual({ status: "unavailable", reason: "Recipient lookup unavailable." });
  });

  it("asks a gateway for the payment chain only, with no mismatch check", async () => {
    const calls: string[] = [];
    const gateway = mintingGateway();
    const result = await resolveRecipient(
      "pay.fkey.eth",
      deps({ calls }, {}, undefined, gateway.ccipRequest),
      undefined,
      8453,
    );
    expect(result).toEqual({
      status: "resolved",
      recipient: expect.objectContaining({ address: gateway.minted[0], gatewayAddress: true }),
    });
    expect(gateway.minted).toHaveLength(1);
    expect(calls).toEqual([`ens:pay.fkey.eth:${BASE_COIN}`, "stealthMetaAddressOf"]);
  });

  it("falls back to the default address when a gateway has none for the chain", async () => {
    const calls: string[] = [];
    const gateway = mintingGateway();
    const ccipRequest: RecipientDeps["ccipRequest"] = async (parameters) => {
      const { args } = decodeFunctionData({ abi: addrAbi, data: parameters.data });
      return args.length === 2 ? "0x" : gateway.ccipRequest(parameters);
    };
    const result = await resolveRecipient(
      "pay.fkey.eth",
      deps({ calls }, {}, undefined, ccipRequest),
      undefined,
      8453,
    );
    expect(result).toMatchObject({
      status: "resolved",
      recipient: { address: gateway.minted[0], gatewayAddress: true },
    });
    expect(result).not.toHaveProperty("networkMismatch");
    expect(calls).toEqual([
      `ens:pay.fkey.eth:${BASE_COIN}`,
      "ens:pay.fkey.eth",
      "stealthMetaAddressOf",
    ]);
  });

  it("fails closed when the gateway errors", async () => {
    const ccipRequest = async (): Promise<Hex> => {
      throw new Error("Synthetic gateway detail");
    };
    expect(
      await resolveRecipient("pay.fkey.id", deps({}, undefined, undefined, ccipRequest)),
    ).toEqual({ status: "unavailable", reason: "Recipient lookup unavailable." });
  });

  it.each([
    ["no Base address", { "60": VITALIK }, undefined],
    ["the same Base address", { "60": VITALIK, [BASE_COIN.toString()]: VITALIK }, undefined],
    ["another Base address", { "60": VITALIK, [BASE_COIN.toString()]: OTHER }, true],
  ] as const)("flags an on-chain name with %s on Base", async (_, record, mismatch) => {
    const calls: string[] = [];
    const result = await resolveRecipient(
      "vitalik.eth",
      deps({ calls, ens: { "vitalik.eth": record } }, {}),
      undefined,
      8453,
    );
    expect(result).toMatchObject({ status: "resolved", recipient: { address: VITALIK } });
    expect(result.status === "resolved" && result.networkMismatch === true).toBe(mismatch === true);
    expect(calls).toEqual([
      `ens:vitalik.eth:${BASE_COIN}`,
      "ens:vitalik.eth",
      "stealthMetaAddressOf",
    ]);
  });

  it.each(["old.wei", "old.gwei", "sub.old.wei"])(
    "reports %s as expired, not as an address",
    async (name) => {
      const calls: string[] = [];
      const expired = [BigInt(namehash(name))];
      expect(await resolveRecipient(name, deps({ calls, expired }))).toEqual({
        status: "expired",
        reason: "Expired",
      });
      expect(calls).toEqual(["resolve", "ownerOf"]);
    },
  );

  it("does not call a name missing when the expiry check fails", async () => {
    expect(await resolveRecipient("old.wei", deps({ offline: true }))).toEqual({
      status: "unavailable",
      reason: "Recipient lookup unavailable.",
    });
  });
});

describe("stealth registration", () => {
  it("reads every chain in parallel without eth_getCode", async () => {
    const mainnetCalls: string[] = [];
    const baseCalls: string[] = [];
    let finish!: (meta: Hex) => void;
    const dependencies = deps({ calls: mainnetCalls }, { calls: baseCalls, meta: META_BYTES });
    const mainnet = dependencies.mainnetClient as unknown as {
      readContract: (request: { functionName: string }) => Promise<unknown>;
    };
    const read = mainnet.readContract;
    mainnet.readContract = (request) =>
      request.functionName === "stealthMetaAddressOf"
        ? new Promise<Hex>((resolve) => {
            mainnetCalls.push("stealthMetaAddressOf");
            finish = resolve;
          })
        : read(request);
    const pending = resolveRecipient("vitalik.eth", dependencies);
    await vi.waitFor(() => expect(baseCalls).toEqual(["stealthMetaAddressOf"]));
    finish("0x");
    expect(await pending).toMatchObject({
      status: "resolved",
      recipient: { stealthMetaAddress: META },
    });
    expect(mainnetCalls).toEqual(["ens:vitalik.eth", "stealthMetaAddressOf"]);
  });

  it("accepts a single-key Ethereum registration", async () => {
    const bytes = META_BYTES.slice(0, 68) as Hex;
    const dependencies = deps({ meta: bytes });
    expect(await lookupStealthMetaAddress(VITALIK, dependencies)).toBe(`st:eth:${bytes}`);
  });

  it("prefers a valid Ethereum entry over Base", async () => {
    const dependencies = deps({ meta: META_BYTES }, { meta: OTHER_META.slice(7) as Hex });
    expect(await lookupStealthMetaAddress(VITALIK, dependencies)).toBe(META);
    expect(await readStealthRegistration(VITALIK, dependencies)).toEqual({
      status: "published",
      entry: { chainId: 1, metaAddress: META },
    });
  });

  it("does not skip an unreadable Ethereum entry for a valid Base one", async () => {
    const dependencies = deps({ meta: "0xdead" }, { meta: META_BYTES });
    const result = await resolveRecipient(VITALIK, dependencies);
    expect(result.status === "resolved" && result.recipient).toMatchObject({
      address: VITALIK,
      stealthUnreadable: true,
    });
    expect(result.status === "resolved" && result.recipient.stealthMetaAddress).toBeUndefined();
  });

  it("ignores a failure on a chain behind the winning entry", async () => {
    const dependencies = deps({ meta: META_BYTES }, { offline: true });
    expect(await lookupStealthMetaAddress(VITALIK, dependencies)).toBe(META);
  });

  it.each(["0x", "0xdead"] as const)(
    "reads a missing registry entry as unregistered, an invalid one as unreadable (%s), ignoring ENS",
    async (meta) => {
      const calls: string[] = [];
      const dependencies = deps({ calls, meta });
      expect(await resolveRecipient("sub.vitalik.eth", dependencies)).toEqual({
        status: "resolved",
        recipient: {
          kind: "ens",
          input: "sub.vitalik.eth",
          address: VITALIK,
          name: "sub.vitalik.eth",
          // Registered but unparseable: still Stealth, so never paid publicly.
          ...(meta !== "0x" && { stealthUnreadable: true }),
        },
      });
      expect(calls).toEqual(["ens:sub.vitalik.eth", "stealthMetaAddressOf"]);
      expect(await lookupStealthMetaAddress(VITALIK, dependencies)).toBeUndefined();
      expect(await readStealthRegistration(VITALIK, dependencies)).toEqual({
        status: "not_published",
      });
    },
  );

  it("reports the winning registration with its chain and keys", async () => {
    const dependencies = deps({}, { meta: META_BYTES });
    expect(await readStealthRegistration(VITALIK, dependencies)).toEqual({
      status: "published",
      entry: { chainId: 8453, metaAddress: META },
    });
  });

  it("does not verify a lower-priority registration when a higher-priority read fails", async () => {
    const dependencies = deps({ offline: true }, { meta: META_BYTES });
    expect(await readStealthRegistration(VITALIK, dependencies)).toEqual({ status: "unknown" });
  });

  it("does not downgrade to unregistered when a later chain fails", async () => {
    const dependencies = deps({}, { offline: true });
    expect(await readStealthRegistration(VITALIK, dependencies)).toEqual({ status: "unknown" });
    expect(await resolveRecipient("vitalik.eth", dependencies)).toMatchObject({
      status: "unavailable",
    });
  });

  it.each([
    ["Ethereum fails, Base answers", deps({ offline: true }, { meta: META_BYTES })],
    ["Base fails, Arbitrum answers", deps({}, { offline: true }, { meta: META_BYTES })],
  ])("fails closed instead of falling through: %s", async (_, dependencies) => {
    expect(await readStealthRegistration(VITALIK, dependencies)).toEqual({ status: "unknown" });
    expect(await lookupStealthMetaAddress(VITALIK, dependencies)).toBeUndefined();
    expect(await resolveRecipient("vitalik.eth", dependencies)).toEqual({
      status: "unavailable",
      reason: "Recipient lookup unavailable.",
    });
  });

  it("ends a stalled chain at the deadline as unavailable", async () => {
    vi.useFakeTimers();
    try {
      const pending = resolveRecipient(
        "vitalik.eth",
        deps({}, { stall: true }, { meta: META_BYTES }),
      );
      await vi.advanceTimersByTimeAsync(LOOKUP_DEADLINE_MS);
      expect(await pending).toEqual({
        status: "unavailable",
        reason: "Recipient lookup unavailable.",
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps a pasted address resolvable when its reverse lookup fails", async () => {
    const dependencies = deps({ meta: META_BYTES });
    const failing = dependencies.mainnetClient as unknown as { getEnsName: () => Promise<never> };
    failing.getEnsName = () => Promise.reject(new Error("Synthetic RPC detail"));
    expect(await resolveRecipient(VITALIK, dependencies)).toEqual({
      status: "resolved",
      recipient: { kind: "address", input: VITALIK, address: VITALIK, stealthMetaAddress: META },
    });
  });

  it("leaves a pasted address unnamed when its reverse lookup stalls", async () => {
    vi.useFakeTimers();
    try {
      const dependencies = deps({ meta: META_BYTES });
      const stalled = dependencies.mainnetClient as unknown as { getEnsName: () => Promise<never> };
      stalled.getEnsName = () => new Promise(() => {});
      const pending = resolveRecipient(VITALIK, dependencies);
      await vi.advanceTimersByTimeAsync(LOOKUP_DEADLINE_MS);
      expect(await pending).toEqual({
        status: "resolved",
        recipient: { kind: "address", input: VITALIK, address: VITALIK, stealthMetaAddress: META },
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("returns unknown on abort and does not downgrade to public on an RPC failure", async () => {
    expect(await readStealthRegistration(VITALIK, deps(), AbortSignal.abort())).toEqual({
      status: "unknown",
    });
    expect(await readStealthRegistration(VITALIK, deps({ offline: true }))).toEqual({
      status: "unknown",
    });
    expect(await resolveRecipient(VITALIK, deps({ offline: true }))).toEqual({
      status: "unavailable",
      reason: "Recipient lookup unavailable.",
    });
  });

  it("ranks registry chains for replacing an entry", () => {
    expect(canReplaceStealthRegistration(1, 8453)).toBe(true);
    expect(canReplaceStealthRegistration(8453, 8453)).toBe(true);
    expect(canReplaceStealthRegistration(42161, 8453)).toBe(false);
    expect(canReplaceStealthRegistration(56, 8453)).toBe(false);
  });

  it("builds unsigned scheme-1 registration calldata", () => {
    const tx = buildRegisterStealthMetaAddressTx(META, 8453);
    expect(tx.to).toBe(REGISTRY);
    expect(tx.value).toBe(0n);
    expect(
      decodeFunctionData({
        abi: parseAbi(["function registerKeys(uint256, bytes)"]),
        data: tx.data,
      }),
    ).toEqual({ functionName: "registerKeys", args: [1n, META_BYTES] });
    expect(() => buildRegisterStealthMetaAddressTx(META, 56)).toThrow(
      "Unsupported registry chain.",
    );
    expect(() => buildRegisterStealthMetaAddressTx("st:eth:0xdead", 1)).toThrow(
      "Invalid stealth meta-address.",
    );
  });
});
