import {
  createPublicClient,
  custom,
  encodeFunctionData,
  encodeFunctionResult,
  namehash,
  parseAbi,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import { mainnet } from "viem/chains";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import recorded from "../../test/fixtures/name-avatars.json";
import {
  AvatarLookupUnavailable,
  imageUrl,
  inlineMetadata,
  METADATA_MAX_BYTES,
  parseNftReference,
  resolveNameAvatar,
  type AvatarDeps,
  type FetchJson,
} from "./avatar.js";
import type { PrimaryName } from "./index.js";

// name-avatars.json holds Ethereum mainnet answers recorded by
// scripts/record-avatar-fixtures.ts on its `recordedAt` date: every eth_call the
// lookup made, keyed by target and calldata, and the token metadata it fetched.
// Answers no public name has (a GNS/WNS text record, an ERC-1155 avatar) are
// encoded below from the contracts' ABIs and marked synthetic.
const VITALIK: Address = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045";
const LUC: Address = "0x225f137127d9067788314bc7fcc1f36746a3c3B5";
const MATOKEN: Address = "0x5A384227B65FA093DEC03Ec34e111Db80A040615";
const OTHER: Address = "0x1111111111111111111111111111111111111111";
const GNS: Address = "0x9D51D507BC7264d4fE8Ad1cf7Fe191933A0a81d6";
const WNS: Address = "0x0000000000696760E15f265e828DB644A0c242EB";
const GAN_PUNKS: Address = "0x31385d3520bced94f77aae104b406994d8f2168c";
const ENS_SERVICE = "https://metadata.ens.domains/mainnet/avatar/";
const GAN_PUNK_METADATA =
  "https://ipfs.filebase.io/ipfs/bafybeiaut3bzu5em62kvsj2xd3i33mlq7cx22appps375as2vuw7wbcdmq/9421";

const ens = (name: string): PrimaryName => ({ name, service: "ENS" });
const textAbi = parseAbi(["function text(uint256 tokenId, string key) view returns (string)"]);
const erc1155Abi = parseAbi([
  "function balanceOf(address account, uint256 id) view returns (uint256)",
  "function uri(uint256 id) view returns (string)",
]);

type Calls = Record<string, Hex>;

/** A client that answers eth_call from recorded (or synthetic) responses only. */
function replay(calls: Calls, seen: string[] = []): PublicClient {
  return createPublicClient({
    chain: mainnet,
    transport: custom(
      {
        async request({ method, params }: { method: string; params: unknown }) {
          if (method !== "eth_call") throw new Error(`Unexpected RPC ${method}`);
          const [{ to, data }] = params as [{ to: string; data: Hex }];
          const key = `${to.toLowerCase()}:${data}`;
          seen.push(to.toLowerCase());
          const answer = calls[key];
          if (answer === undefined) throw new Error(`No recorded answer for ${key.slice(0, 60)}`);
          return answer;
        },
      },
      { retryCount: 0 },
    ),
  }) as PublicClient;
}

const recordedFetch: FetchJson = async (url) => {
  const body = (recorded.metadata as Record<string, unknown>)[url];
  if (body === undefined) throw new Error(`No recorded metadata for ${url}`);
  return body;
};

function deps(calls: Calls = {}, fetchJson: FetchJson = recordedFetch): AvatarDeps {
  return {
    mainnetClient: replay({ ...(recorded.rpc as Calls), ...calls }),
    clientFor: () => undefined,
    fetchJson,
  };
}

function textCall(registry: Address, name: string, value: string): Calls {
  const data = encodeFunctionData({
    abi: textAbi,
    functionName: "text",
    args: [BigInt(namehash(name)), "avatar"],
  });
  return {
    [`${registry.toLowerCase()}:${data}`]: encodeFunctionResult({
      abi: textAbi,
      functionName: "text",
      result: value,
    }),
  };
}

let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => warn.mockRestore());

describe("resolveNameAvatar (recorded mainnet)", () => {
  it("uses an https avatar record, then ENS's service", async () => {
    expect(await resolveNameAvatar(ens("vitalik.eth"), VITALIK, deps(), "self")).toEqual([
      "https://euc.li/vitalik.eth",
      `${ENS_SERVICE}vitalik.eth`,
    ]);
    expect(recorded.results["vitalik.eth"]).toEqual([
      "https://euc.li/vitalik.eth",
      `${ENS_SERVICE}vitalik.eth`,
    ]);
    expect(warn).not.toHaveBeenCalled();
  });

  it("serves an ipfs:// record through the gateway", async () => {
    expect(await resolveNameAvatar(ens("luc.eth"), LUC, deps(), "self")).toEqual([
      "https://ipfs.filebase.io/ipfs/bafkreifnrjhkl7ccr2ifwn2n7ap6dh2way25a6w5x2szegvj5pt4b5nvfu",
      `${ENS_SERVICE}luc.eth`,
    ]);
  });

  it("shows an NFT avatar the name's address owns, from the token metadata", async () => {
    expect(await resolveNameAvatar(ens("matoken.eth"), MATOKEN, deps(), "self")).toEqual([
      "https://ipfs.filebase.io/ipfs/QmRagxjj2No4T8gNCjpM42mLZGQE3ZwMYdTFUYe6e6LMBG",
      `${ENS_SERVICE}matoken.eth`,
    ]);
  });

  it("refuses an NFT avatar the address does not own (ENSIP-12)", async () => {
    const seen: string[] = [];
    const dependencies = { ...deps(), mainnetClient: replay(recorded.rpc as Calls, seen) };
    expect(await resolveNameAvatar(ens("matoken.eth"), OTHER, dependencies, "self")).toEqual([]);
    // ownerOf was asked; tokenURI and the metadata never were.
    expect(seen.filter((to) => to === GAN_PUNKS)).toHaveLength(1);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("does not own"));
  });

  it("keeps ENS's service when an owned NFT's metadata is unreachable", async () => {
    const offline: FetchJson = async (url) => {
      throw new Error(`429 from ${url}`);
    };
    expect(await resolveNameAvatar(ens("matoken.eth"), MATOKEN, deps({}, offline), "self")).toEqual(
      [`${ENS_SERVICE}matoken.eth`],
    );
    expect(warn).toHaveBeenCalledWith("ENS NFT avatar metadata is unavailable.", "Error");
    expect(Object.keys(recorded.metadata)).toEqual([GAN_PUNK_METADATA]);
  });

  it.each([
    ["GNS", "gns.gwei", "0xbBBCe157ecBB945b1F92Af88413b911910C727c8"],
    ["WNS", "eth.wei", "0xD24C9bd55ed078806894104Df1D95E955C7419ae"],
  ] as const)("has no avatar for a %s name without a record", async (service, name, owner) => {
    expect(await resolveNameAvatar({ name, service }, owner, deps(), "self")).toEqual([]);
    expect(warn).not.toHaveBeenCalled();
  });
});

describe("resolveNameAvatar (synthetic records)", () => {
  it.each([
    ["GNS", GNS, "gns.gwei"],
    ["WNS", WNS, "eth.wei"],
  ] as const)(
    "reads a %s avatar text record, with no ENS service",
    async (service, registry, name) => {
      const calls = textCall(registry, name, "ar://4wHcQzlSFlLWw5ycmMGDhQtVEaPJ6fUOyGhAnGg0aHY");
      expect(await resolveNameAvatar({ name, service }, OTHER, deps(calls), "self")).toEqual([
        "https://arweave.net/4wHcQzlSFlLWw5ycmMGDhQtVEaPJ6fUOyGhAnGg0aHY",
      ]);
    },
  );

  it("checks an ERC-1155 avatar by balance and substitutes the hex id", async () => {
    const contract: Address = "0xb32979486938aa9694bfc898f35dbed459f44424";
    const id = 10063n;
    const call = (
      functionName: "balanceOf" | "uri",
      args: readonly unknown[],
      result: unknown,
    ) => ({
      [`${contract}:${encodeFunctionData({ abi: erc1155Abi, functionName, args } as never)}`]:
        encodeFunctionResult({ abi: erc1155Abi, functionName, result } as never),
    });
    const fetched: string[] = [];
    const fetchJson: FetchJson = async (url) => {
      fetched.push(url);
      return { image: "ipfs://QmSP4nq9fnN9dAiCj42ug9Wa79rqmQerZXZch82VqpiH7U/image.gif" };
    };
    const calls = {
      ...textCall(GNS, "gns.gwei", `eip155:1/erc1155:${contract}/${id}`),
      ...call("balanceOf", [OTHER, id], 1n),
      ...call("uri", [id], "https://api.example/{id}.json"),
    };
    expect(
      await resolveNameAvatar(
        { name: "gns.gwei", service: "GNS" },
        OTHER,
        deps(calls, fetchJson),
        "self",
      ),
    ).toEqual([
      "https://ipfs.filebase.io/ipfs/QmSP4nq9fnN9dAiCj42ug9Wa79rqmQerZXZch82VqpiH7U/image.gif",
    ]);
    expect(fetched).toEqual([`https://api.example/${id.toString(16).padStart(64, "0")}.json`]);

    const unowned = { ...calls, ...call("balanceOf", [OTHER, id], 0n) };
    expect(
      await resolveNameAvatar(
        { name: "gns.gwei", service: "GNS" },
        OTHER,
        deps(unowned, fetchJson),
        "self",
      ),
    ).toEqual([]);
  });

  it.each([
    "http://example.com/a.png",
    "javascript:alert(1)",
    "eip155:1/erc721:0xnot-an-address/1",
  ])("draws no avatar for the unusable record %s, and says why", async (record) => {
    const calls = textCall(WNS, "eth.wei", record);
    expect(
      await resolveNameAvatar({ name: "eth.wei", service: "WNS" }, OTHER, deps(calls), "self"),
    ).toEqual([]);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("throws, logging the cause only, when the chain cannot be read (not a cacheable miss)", async () => {
    const dependencies: AvatarDeps = { ...deps(), mainnetClient: replay({}) };
    await expect(
      resolveNameAvatar(ens("vitalik.eth"), VITALIK, dependencies, "self"),
    ).rejects.toBeInstanceOf(AvatarLookupUnavailable);
    expect(warn).toHaveBeenCalledWith("ENS avatar lookup failed.", expect.any(String));
    // No name, record or address reaches the console.
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/vitalik|0xd8da/i);
  });

  it("rejects with the abort reason, silently, once aborted", async () => {
    const controller = new AbortController();
    controller.abort(new Error("left the page"));
    await expect(
      resolveNameAvatar(ens("vitalik.eth"), VITALIK, deps(), "self", controller.signal),
    ).rejects.toThrow("left the page");
    expect(warn).not.toHaveBeenCalled();
  });
});

describe("resolveNameAvatar for a counterparty (someone else's name)", () => {
  it.each([
    ["vitalik.eth", VITALIK],
    ["luc.eth", LUC],
    ["matoken.eth", MATOKEN],
  ] as const)("loads %s only through ENS's metadata service", async (name, owner) => {
    const fetched: string[] = [];
    const fetchJson: FetchJson = async (url) => {
      fetched.push(url);
      throw new Error("must not fetch a payee-chosen host");
    };
    expect(await resolveNameAvatar(ens(name), owner, deps({}, fetchJson), "counterparty")).toEqual([
      `${ENS_SERVICE}${name}`,
    ]);
    expect(fetched).toEqual([]);
  });

  it("still applies the ENSIP-12 owner check", async () => {
    expect(await resolveNameAvatar(ens("matoken.eth"), OTHER, deps(), "counterparty")).toEqual([]);
  });

  it("reads nothing for a GNS or WNS counterparty: no fixed source exists", async () => {
    const seen: string[] = [];
    const dependencies = { ...deps(), mainnetClient: replay(recorded.rpc as Calls, seen) };
    const calls = textCall(WNS, "eth.wei", "https://example.com/a.png");
    expect(
      await resolveNameAvatar(
        { name: "eth.wei", service: "WNS" },
        OTHER,
        { ...dependencies, mainnetClient: replay(calls, seen) },
        "counterparty",
      ),
    ).toEqual([]);
    expect(seen).toEqual([]);
  });
});

describe("token metadata", () => {
  it.each([
    ['data:application/json,{"image":"https://example.com/a.png"}'],
    ['data:application/json;utf8,{"image":"https://example.com/a.png"}'],
    [
      "data:application/json;charset=utf-8,%7B%22image%22%3A%22https%3A%2F%2Fexample.com%2Fa.png%22%7D",
    ],
    [`data:application/json;base64,${btoa('{"image":"https://example.com/a.png"}')}`],
  ])("reads inline metadata %s", (uri) => {
    expect(inlineMetadata(uri)).toEqual({ image: "https://example.com/a.png" });
  });

  it("refuses oversized inline metadata", () => {
    const huge = `data:application/json,${JSON.stringify({ image: "x".repeat(METADATA_MAX_BYTES * 2) })}`;
    expect(() => inlineMetadata(huge)).toThrow("too large");
  });

  it("fetches metadata without credentials, referrer or redirects, and caps its size", async () => {
    const requests: RequestInit[] = [];
    const respond = (body: string) =>
      vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
        requests.push(init);
        return new Response(body, { status: 200 });
      });
    const ownDeps = (): AvatarDeps => ({ ...deps(), fetchJson: undefined });
    try {
      respond(
        JSON.stringify(recorded.metadata[GAN_PUNK_METADATA as keyof typeof recorded.metadata]),
      );
      expect(await resolveNameAvatar(ens("matoken.eth"), MATOKEN, ownDeps(), "self")).toEqual(
        recorded.results["matoken.eth"],
      );
      expect(requests[0]).toMatchObject({
        credentials: "omit",
        referrerPolicy: "no-referrer",
        redirect: "error",
      });
      respond(JSON.stringify({ image: "x".repeat(METADATA_MAX_BYTES) }));
      expect(await resolveNameAvatar(ens("matoken.eth"), MATOKEN, ownDeps(), "self")).toEqual([
        `${ENS_SERVICE}matoken.eth`,
      ]);
      expect(warn).toHaveBeenCalledWith(
        "ENS NFT avatar metadata is unavailable.",
        "Token metadata is too large.",
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("substitutes every ERC-1155 {id}", async () => {
    const contract: Address = "0xb32979486938aa9694bfc898f35dbed459f44424";
    const id = 7n;
    const call = (
      functionName: "balanceOf" | "uri",
      args: readonly unknown[],
      result: unknown,
    ) => ({
      [`${contract}:${encodeFunctionData({ abi: erc1155Abi, functionName, args } as never)}`]:
        encodeFunctionResult({ abi: erc1155Abi, functionName, result } as never),
    });
    const fetched: string[] = [];
    const fetchJson: FetchJson = async (url) => {
      fetched.push(url);
      return { image_data: "<?xml version='1.0'?><svg xmlns='http://www.w3.org/2000/svg'/>" };
    };
    const calls = {
      ...textCall(GNS, "gns.gwei", `eip155:1/erc1155:${contract}/${id}`),
      ...call("balanceOf", [OTHER, id], 1n),
      ...call("uri", [id], "https://api.example/{id}/{id}.json"),
    };
    const hex = id.toString(16).padStart(64, "0");
    const [source] = await resolveNameAvatar(
      { name: "gns.gwei", service: "GNS" },
      OTHER,
      deps(calls, fetchJson),
      "self",
    );
    expect(fetched).toEqual([`https://api.example/${hex}/${hex}.json`]);
    expect(source).toMatch(/^data:image\/svg\+xml,/);
  });
});

describe("avatar URIs", () => {
  it.each([
    [
      "eip155:1/erc721:0x31385d3520bced94f77aae104b406994d8f2168c/9421",
      { chainId: 1, standard: "erc721", tokenId: 9421n },
    ],
    [
      "did:nft:eip155:1_erc1155:0xb32979486938aa9694bfc898f35dbed459f44424_10063",
      { chainId: 1, standard: "erc1155", tokenId: 10063n },
    ],
    [
      "EIP155:8453/ERC721:0x31385D3520BCED94F77AAE104B406994D8F2168C/0x10",
      { chainId: 8453, standard: "erc721", tokenId: 16n },
    ],
  ])("parses %s", (record, expected) => {
    expect(parseNftReference(record)).toMatchObject(expected);
  });

  it.each([
    "eip155:1/erc20:0x31385d3520bced94f77aae104b406994d8f2168c/1",
    "eip155:1/erc721:0x12/1",
  ])("rejects %s", (record) => expect(parseNftReference(record)).toBeNull());

  it.each([
    ["https://example.com/a.png", "https://example.com/a.png"],
    ["data:image/png;base64,iVBORw0KGgo=", "data:image/png;base64,iVBORw0KGgo="],
    ["ipfs://ipfs/QmX/a.png", "https://ipfs.filebase.io/ipfs/QmX/a.png"],
    ["ipns://name.example", "https://ipfs.filebase.io/ipns/name.example"],
    ["<svg xmlns='http://www.w3.org/2000/svg'/>", expect.stringMatching(/^data:image\/svg\+xml,/)],
    ["http://example.com/a.png", null],
    ["data:text/html,<script>", null],
    ["javascript:alert(1)", null],
    ["https://localhost/a.png", null],
    ["https://127.0.0.1:8545/a.png", null],
    ["https://2130706433/a.png", null],
    ["https://0x7f.1/a.png", null],
    ["https://192.168.1.1/a.png", null],
    ["https://[::1]/a.png", null],
    ["https://[fe80::1]/a.png", null],
    ["https://router/a.png", null],
    ["https://nas.local/a.png", null],
    ["https://printer.home.arpa/a.png", null],
    ["https://user:pass@example.com/a.png", null],
    ["https://8.8.8.8/a.png", null],
  ])("maps %s to a displayable URL", (uri, expected) => {
    expect(imageUrl(uri)).toEqual(expected);
  });
});
