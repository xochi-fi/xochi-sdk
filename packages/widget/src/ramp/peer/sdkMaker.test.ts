import { afterEach, describe, expect, it, vi } from "vitest";
import { atomic, type RampIntent } from "@xochi/client";
import { createWalletClient, custom, decodeFunctionData, erc20Abi } from "viem";
import { NetworkError, Zkp2pClient, type PreparedTransaction } from "@zkp2p/sdk";
import { createLiveMakerSDK } from "../offramp/port.js";
import vectors from "./fixtures/peer-maker-calldata.json";
import { peerConfiguration } from "./discovery.js";
import { createSDKMakerIO, type MakerExecutionTerms, type UnsignedMakerSDK } from "./sdkMaker.js";
import { MakerSetupRequired, MakerWithdrawalBlocked } from "./offramp.js";
import { peerPayeeHash } from "./payeeHash.js";
const config = peerConfiguration();
const now = Date.parse("2026-11-16T00:00:00Z");
const wallet = "0x000000000000000000000000000000000000dEaD";
const intent: RampIntent = {
  contract_version: "ramp/1",
  kind: "intent",
  direction: "offramp",
  fiat: { kind: "fiat", currency: "USD", decimals: 6 },
  crypto: config.settlement,
  exact: { side: "crypto", money: { asset: config.settlement, atomic: atomic("2000000") } },
  recipient: wallet,
};
const tx: PreparedTransaction = {
  chainId: 8453,
  to: config.escrow as `0x${string}`,
  data: "0x1234",
  value: 0n,
};
class MemorySDK implements UnsignedMakerSDK {
  registered = 0;
  deposits: Parameters<UnsignedMakerSDK["prepareCreateDeposit"]>[0][] = [];
  partial: string[] = [];
  full = 0;
  refusal?: string;
  /** What Peer answers; absent, the hash of the account it was sent. */
  answer?: string;
  async registerPayeeDetails({
    payeeData,
  }: Parameters<UnsignedMakerSDK["registerPayeeDetails"]>[0]) {
    this.registered++;
    if (this.refusal)
      throw Object.assign(new Error("[synthetic-redacted-error]"), { code: this.refusal });
    return { hashedOnchainIds: [this.answer ?? peerPayeeHash(payeeData[0].offchainId)] };
  }
  async prepareCreateDeposit(input: Parameters<UnsignedMakerSDK["prepareCreateDeposit"]>[0]) {
    this.deposits.push(input);
    return { prepared: tx, depositDetails: [] };
  }
  removeFunds = {
    prepare: async (input: Parameters<UnsignedMakerSDK["removeFunds"]["prepare"]>[0]) => {
      this.partial.push(input.amount.toString());
      return tx;
    },
  };
  withdrawDeposit = {
    prepare: async () => {
      this.full++;
      return tx;
    },
  };
}
function setup<T extends UnsignedMakerSDK>(sdk: T) {
  const terms: MakerExecutionTerms & { capabilityRevision: string } = {
    minimum: "1000000",
    maximum: "5000000",
    conversionRate: "1000000000000000000",
    validUntil: new Date(now + 20_000).toISOString(),
    capabilityRevision: "reviewed",
  };
  const io = createSDKMakerIO({
    sdk,
    discovery: { now: () => now },
    executionTerms: async () => terms,
    reads: {
      readiness: async () => ({
        oracleFresh: true,
        requiresIdentityAttestation: false,
        identityAttested: false,
        sellerSetup: "ready",
      }),
      allowance: async () => true,
      reconcile: async () => ({ state: "pending" }),
      deposit: async () => ({
        remaining: "2000000",
        unmatched: "2000000",
        filled: "0",
        withdrawn: "0",
        activeIntents: 0,
        closed: false,
      }),
    },
  });
  return { sdk, io, terms };
}
describe("SDK maker preparation port", () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    ["staging", "https://api-staging.zkp2p.xyz"],
    ["production", "https://api.zkp2p.xyz"],
    ["preproduction", "https://api-preprod.zkp2p.xyz"],
  ] as const)(
    "registers with the %s curator through the pinned SDK",
    async (environment, origin) => {
      const request = vi.fn(async () => {
        throw new Error("Unexpected RPC request");
      });
      const hash = peerPayeeHash("@Synthetic-Account");
      const fetch = vi.fn<typeof globalThis.fetch>(async () =>
        Response.json({ success: true, responseObject: { hashedOnchainId: hash } }),
      );
      vi.stubGlobal("fetch", fetch);
      const { io } = setup(createLiveMakerSDK(wallet, { request }, environment));

      await expect(io.registerOwnPayee("revolut", "@Synthetic-Account")).resolves.toBe(hash);
      expect(fetch).toHaveBeenCalledExactlyOnceWith(
        `${origin}/v2/makers/create`,
        expect.objectContaining({ method: "POST" }),
      );
      expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toEqual({
        processorName: "revolut",
        offchainId: "@Synthetic-Account",
      });
      expect(request).not.toHaveBeenCalled();
    },
  );

  it.each([
    { status: 400, payload: { errorCode: "SELLER_AUTOPILOT_REQUIRED" }, setupRefusal: true },
    { status: 403, payload: { code: "SELLER_CREDENTIAL_REQUIRED" }, setupRefusal: true },
    { status: 422, payload: { errorCode: "IDENTITY_ATTESTATION_REQUIRED" }, setupRefusal: true },
    { status: 403, payload: { errorCode: "UNKNOWN_ERROR" }, setupRefusal: false },
    { status: 500, payload: { code: "SELLER_CREDENTIAL_REQUIRED" }, setupRefusal: false },
    { status: 403, payload: { code: ["SELLER_CREDENTIAL_REQUIRED"] }, setupRefusal: false },
    { status: 403, payload: undefined, setupRefusal: false },
  ])(
    "sanitizes an SDK registration response (case $#)",
    async ({ status, payload, setupRefusal }) => {
      const account = "@Synthetic-Account";
      const message = `Seller credential required for ${account}`;
      vi.stubGlobal(
        "fetch",
        vi.fn(async () =>
          payload === undefined
            ? new Response(message, { status })
            : Response.json({ ...payload, message }, { status }),
        ),
      );
      const { io } = setup(createLiveMakerSDK(wallet, { request: vi.fn() }, "staging"));
      const failure = io.registerOwnPayee("revolut", account);
      await expect(failure).rejects.toThrow(
        setupRefusal ? /^setup_required$/ : /^provider_declined$/,
      );
      await expect(failure).rejects.not.toHaveProperty("cause");
      await expect(failure).rejects.not.toHaveProperty("details");
    },
  );

  it("encodes exact ERC-20 approval without invoking a signer", async () => {
    const { io } = setup(new MemorySDK());
    const prepared = await io.prepareApproval("2000000");
    const decoded = decodeFunctionData({ abi: erc20Abi, data: prepared.data });
    expect(prepared.to.toLowerCase()).toBe(config.settlement.asset_id.toLowerCase());
    expect(decoded.functionName).toBe("approve");
    expect(decoded.args).toEqual([config.escrow, 2000000n]);
  });
  it.each(["revolut", "xmoney"])(
    "refuses a %s payee that is not the typed account",
    async (rail) => {
      const { io, sdk } = setup(new MemorySDK());
      sdk.answer = peerPayeeHash("someone-else");
      await expect(io.registerOwnPayee(rail, "alice")).rejects.toThrow("provider_declined");
      sdk.answer = peerPayeeHash("alice").toUpperCase().replace("0X", "0x");
      await expect(io.registerOwnPayee(rail, "alice")).resolves.toBe(sdk.answer);
    },
  );
  it("registers privately and uses only SDK unsigned prepare methods", async () => {
    const { io, sdk } = setup(new MemorySDK());
    const payeeHash = await io.registerOwnPayee("revolut", "[synthetic-own-account]");
    await io.prepareDeposit({
      intent,
      rail: "revolut",
      amount: "2000000",
      payeeHash,
      capabilityRevision: "reviewed",
    });
    expect(sdk.registered).toBe(1);
    expect(sdk.deposits[0]).toMatchObject({
      amount: 2000000n,
      intentAmountRange: { min: 1000000n, max: 2000000n },
      payeeDetailsHashes: [payeeHash],
      retainOnEmpty: true,
    });
    expect(sdk.deposits[0]).not.toHaveProperty("payeeData");
    await io.prepareWithdrawal("123", "1000000", false);
    await io.prepareWithdrawal("123", "2000000", true);
    expect(sdk.partial).toEqual(["1000000"]);
    expect(sdk.full).toBe(1);
  });
  it.each(["paypal", "alipay"])("enforces documented identity setup for %s", async (rail) => {
    const { io } = setup(new MemorySDK());
    expect((await io.readiness(intent, rail)).requiresIdentityAttestation).toBe(true);
  });
  it.each([
    "SELLER_AUTOPILOT_REQUIRED",
    "SELLER_CREDENTIAL_REQUIRED",
    "IDENTITY_ATTESTATION_REQUIRED",
  ])("sanitizes explicit setup refusal %s", async (code) => {
    const { io, sdk } = setup(new MemorySDK());
    sdk.refusal = code;
    await expect(io.registerOwnPayee("revolut", "[synthetic-own-account]")).rejects.toBeInstanceOf(
      MakerSetupRequired,
    );
  });
  it("tells an unreachable Peer apart from a refusal", async () => {
    const { io, sdk } = setup(new MemorySDK());
    sdk.registerPayeeDetails = async () => {
      throw new NetworkError("Failed to connect to API server", {});
    };
    await expect(io.registerOwnPayee("revolut", "[synthetic-own-account]")).rejects.toThrow(
      "provider_timeout",
    );
  });
  it("sanitizes withdrawal refusal and rejects stale execution prices", async () => {
    const { io, sdk, terms } = setup(new MemorySDK());
    sdk.refusal = "ACTIVE_INTENT_BLOCKS_WITHDRAWAL";
    await expect(io.registerOwnPayee("revolut", "[synthetic-own-account]")).rejects.toBeInstanceOf(
      MakerWithdrawalBlocked,
    );
    terms.validUntil = new Date(now).toISOString();
    await expect(
      io.prepareDeposit({
        intent,
        rail: "revolut",
        amount: "2000000",
        payeeHash: "[synthetic-hash]",
        capabilityRevision: "reviewed",
      }),
    ).rejects.toThrow("provider_declined");
    expect(sdk.deposits).toHaveLength(0);
  });
  it("rejects pricing changes after review before preparing calldata", async () => {
    const { io, sdk, terms } = setup(new MemorySDK());
    terms.conversionRate = "900000000000000000";
    terms.capabilityRevision = "changed";
    await expect(
      io.prepareDeposit({
        intent,
        rail: "revolut",
        amount: "2000000",
        payeeHash: `0x${"3".repeat(64)}`,
        capabilityRevision: "reviewed",
      }),
    ).rejects.toThrow("provider_declined");
    expect(sdk.deposits).toHaveLength(0);
  });
  it.each(vectors.cases)("matches the Raxol unsigned deposit for $amount", async (vector) => {
    const sdk = new Zkp2pClient({
      chainId: 8453,
      rpcUrl: "https://unused.invalid",
      walletClient: createWalletClient({
        transport: custom({
          request: async () => {
            throw new Error("Unexpected wallet request");
          },
        }),
      }),
    });
    const { io, terms } = setup(sdk);
    Object.assign(terms, vector.terms);
    const prepared = await io.prepareDeposit({
      intent,
      rail: vector.rail,
      amount: vector.amount,
      payeeHash: vector.payee_hash,
      capabilityRevision: terms.capabilityRevision,
    });
    const { data, ...transaction } = vector.transaction;
    expect({
      chain_id: prepared.chainId,
      to: prepared.to.toLowerCase(),
      value: prepared.value.toString(),
    }).toEqual(transaction);
    // Raxol lets Peer keep the last 0.1 USDC; the widget leaves it to the user. The flag
    // is the tenth field of the deposit: the selector, its offset, then ten words.
    const flag = "0x".length + 8 + 64 * 11 - 1;
    expect(data[flag]).toBe("0");
    expect(prepared.data).toBe(`${data.slice(0, flag)}1${data.slice(flag + 1)}`);
  });
});
