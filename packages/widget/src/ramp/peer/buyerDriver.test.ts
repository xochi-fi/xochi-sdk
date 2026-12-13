import * as peerSdk from "@zkp2p/sdk";
import {
  resolveFiatCurrencyBytes32,
  Zkp2pClient,
  type FulfillIntentMethodParams,
  type IndexerIntent,
} from "@zkp2p/sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  encodeAbiParameters,
  encodeEventTopics,
  erc20Abi,
  parseAbiItem,
  type Address,
  type Hex,
  type PublicClient,
  type WalletClient,
} from "viem";
import { createPeerBuyerDriver, peerRecipientTransfer } from "./buyerDriver.js";
import * as walletAuth from "./walletAuth.js";
vi.mock("@zkp2p/sdk", { spy: true });
import { peerConfiguration } from "./discovery.js";
import { digest } from "./normalization.js";
const token = peerConfiguration().settlement.asset_id as Address;
const recipient = "0x1111111111111111111111111111111111111111";
const vault = "0x2222222222222222222222222222222222222222";
const other = "0x3333333333333333333333333333333333333333";
function transfer(address: Address, to: Address, value: bigint, from: Address = vault) {
  return {
    address,
    blockHash: null,
    blockNumber: null,
    logIndex: null,
    transactionHash: null,
    transactionIndex: null,
    removed: false,
    data: encodeAbiParameters([{ type: "uint256" }], [value]),
    topics: encodeEventTopics({ abi: erc20Abi, eventName: "Transfer", args: { from, to } }) as [
      Hex,
      ...Hex[],
    ],
  };
}
it("requires the actual reviewed USDC payment, not a closed payout lock or unrelated transfer", () => {
  expect(peerRecipientTransfer([], token, recipient, 1000000n, vault)).toBe(false);
  for (const logs of [
    [transfer(token, vault, 1000000n)],
    [transfer(other, recipient, 1000000n)],
    [transfer(token, recipient, 999999n)],
    [transfer(token, recipient, 1000000n, other)],
    [transfer(token, other, 1000000n)],
  ])
    expect(peerRecipientTransfer(logs, token, recipient, 1000000n, vault)).toBe(false);
  expect(
    peerRecipientTransfer(
      [transfer(token, recipient, 1000000n)],
      token,
      recipient,
      1000000n,
      vault,
    ),
  ).toBe(true);
});

const approvedAfter = 1_800_000_000_000;
const operationId = "reviewed-purchase";
const signalHash = `0x${"1".repeat(64)}` as Hex;
const txHash = `0x${"2".repeat(64)}` as Hex;
const payeeId = `0x${"3".repeat(64)}` as Hex;
const exact = {
  owner: recipient as Address,
  to: recipient as Address,
  escrow: peerConfiguration().escrow as Address,
  depositId: 1n,
  amount: 100000000n,
  conversionRate: 1000000000000000000n,
  paymentMethod: peerConfiguration().rails.venmo.paymentMethodHash as Hex,
  fiatCurrency: resolveFiatCurrencyBytes32("USD"),
  timestamp: BigInt(approvedAfter / 1000 + 1),
  payeeId,
};
function checkpointTerms(escrow: string) {
  return digest([
    exact.owner,
    exact.to,
    escrow.toLowerCase(),
    "1",
    "100000000",
    "1000000000000000000",
    exact.paymentMethod.toLowerCase(),
    exact.fiatCurrency.toLowerCase(),
  ]);
}
const lookup = {
  operationId,
  wallet: recipient,
  rail: "venmo",
  currency: "USD",
  payAtomic: "100000000",
  receiveAtomic: "100000000",
  approvedAfter,
};

function resumeFixture(
  status: IndexerIntent["status"],
  indexed = exact,
  signaled = indexed,
  live = signaled,
  environment?: "production" | "staging" | "preproduction",
) {
  const config = peerConfiguration({ environment });
  const terms = checkpointTerms(config.escrow);
  const signalEvent = parseAbiItem(
    "event IntentSignaled(bytes32 indexed intentHash, address indexed escrow, uint256 indexed depositId, bytes32 paymentMethod, address owner, address to, uint256 amount, bytes32 fiatCurrency, uint256 conversionRate, uint256 timestamp, bytes32 groupId, address arbitrator)",
  );
  const params = signalEvent.inputs.filter((input) => !("indexed" in input && input.indexed));
  const readPayee = vi.fn(async () => undefined);
  const receipt = {
    status: "success",
    from: recipient,
    to: config.orchestrator,
    blockNumber: 123n,
    logs: [
      {
        address: config.orchestrator,
        topics: encodeEventTopics({
          abi: [signalEvent],
          eventName: "IntentSignaled",
          args: { intentHash: signalHash, escrow: signaled.escrow, depositId: signaled.depositId },
        }),
        data: encodeAbiParameters(params, [
          signaled.paymentMethod,
          signaled.owner,
          signaled.to,
          signaled.amount,
          signaled.fiatCurrency,
          signaled.conversionRate,
          signaled.timestamp,
          txHash,
          other,
        ]),
      },
    ],
  };
  const checkpoints = new Map([
    [
      `xochi:peer-buyer-binding:v1:${operationId}`,
      JSON.stringify({
        terms,
        payee: digest([terms, payeeId]),
        payAtomic: lookup.payAtomic,
        receiveAtomic: lookup.receiveAtomic,
        after: approvedAfter + 1,
        before: approvedAfter + 120_000,
      }),
    ],
  ]);
  const driver = createPeerBuyerDriver({
    environment,
    wallet: { account: { address: recipient } } as unknown as WalletClient,
    publicClient: {
      chain: { id: 8453 },
      async readContract() {
        return 3600n;
      },
      async waitForTransactionReceipt() {
        return receipt;
      },
    } as unknown as PublicClient,
    resumeStorage: {
      getItem: (key) => checkpoints.get(key) ?? null,
      setItem: (key, value) => {
        checkpoints.set(key, value);
      },
      removeItem: (key) => {
        checkpoints.delete(key);
      },
    },
    resumeReads: {
      async intent() {
        return {
          ...live,
          referralFees: [],
          payerCommitment: "0x",
          takerWhitelisted: false,
          arbitrator: other,
        };
      },
      payee: readPayee,
      async ownerIntents() {
        return [
          {
            id: signalHash,
            owner: indexed.owner,
            toAddress: indexed.to,
            orchestratorAddress: config.orchestrator,
            verifier: other,
            paymentMethodHash: indexed.paymentMethod,
            fiatCurrency: indexed.fiatCurrency,
            signalTimestamp: indexed.timestamp.toString(),
            amount: indexed.amount.toString(),
            conversionRate: indexed.conversionRate.toString(),
            depositId: indexed.depositId.toString(),
            intentHash: signalHash,
            isExpired: status === "PRUNED",
            status,
            signalTxHash: txHash,
            fulfillTxHash: txHash,
          },
        ];
      },
    },
  });
  return { resume: driver.resume!, fulfill: driver.fulfill, readPayee, checkpoints };
}

it.each([
  [undefined, "https://attestation-service.zkp2p.xyz"],
  ["staging", "https://attestation-service-staging.zkp2p.xyz"],
  ["preproduction", "https://attestation-service.zkp2p.xyz"],
] as const)(
  "prepares %s fulfillment with only the selected attestor",
  async (environment, origin) => {
    const config = peerConfiguration({ environment });
    const intent = { ...exact, escrow: config.escrow as Address };
    const fixture = resumeFixture("SIGNALED", intent, intent, intent, environment);
    const proof = {
      proofType: "buyerTee" as const,
      encryptedSessionMaterial: "synthetic-capture",
      params: {},
    };
    const stop = new Error("stop before attestation or wallet submission");
    const read = vi.spyOn(Zkp2pClient.prototype, "getIntent").mockResolvedValue({
      intent,
    } as Awaited<ReturnType<Zkp2pClient["getIntent"]>>);
    const prepare = vi
      .spyOn(
        Zkp2pClient.prototype as unknown as {
          prepareFulfillIntent(params: FulfillIntentMethodParams): Promise<unknown>;
        },
        "prepareFulfillIntent",
      )
      .mockRejectedValue(stop);
    try {
      expect(await fixture.resume(lookup)).toMatchObject({
        kind: "active",
        intentHash: signalHash,
      });
      await expect(fixture.fulfill(signalHash, proof)).rejects.toBe(stop);
      expect(prepare).toHaveBeenCalledExactlyOnceWith({
        intentHash: signalHash,
        proof,
        orchestratorAddress: config.orchestrator,
        attestationServiceUrl: origin,
        attestationServiceFallbackUrls: [],
      });
    } finally {
      prepare.mockRestore();
      read.mockRestore();
    }
  },
);

it.each(["SIGNALED", "PRUNED", "FULFILLED"] as const)(
  "rejects an older 40 USD %s intent during recovery of a 100 USD purchase",
  async (status) => {
    const { resume, readPayee } = resumeFixture(status, {
      ...exact,
      amount: 40000000n,
      timestamp: BigInt((approvedAfter - 60_000) / 1000),
    });
    expect(await resume(lookup)).toBeUndefined();
    expect(readPayee).not.toHaveBeenCalled();
  },
);

it.each(["SIGNALED", "PRUNED", "FULFILLED"] as const)(
  "requires exact %s economic terms in the indexer and signal receipt",
  async (status) => {
    const mismatch = { ...exact, conversionRate: exact.conversionRate + 1n };
    for (const fixture of [
      resumeFixture(status, mismatch),
      resumeFixture(status, exact, mismatch),
    ]) {
      expect(await fixture.resume(lookup)).toBeUndefined();
      expect(fixture.readPayee).not.toHaveBeenCalled();
    }
  },
);

it("rejects a matching intent outside the submission window", async () => {
  const { resume, readPayee } = resumeFixture("SIGNALED", {
    ...exact,
    timestamp: BigInt(approvedAfter / 1000 + 121),
  });
  expect(await resume(lookup)).toBeUndefined();
  expect(readPayee).not.toHaveBeenCalled();
});

it("requires the reviewed amounts, the original checkpoint, and the live payee", async () => {
  const fixture = resumeFixture("SIGNALED");
  expect(await fixture.resume({ ...lookup, payAtomic: "40000000" })).toBeUndefined();
  expect(await fixture.resume({ ...lookup, receiveAtomic: "40000000" })).toBeUndefined();
  expect(fixture.readPayee).not.toHaveBeenCalled();
  fixture.checkpoints.clear();
  expect(await fixture.resume(lookup)).toBeUndefined();
  expect(fixture.readPayee).not.toHaveBeenCalled();

  const mismatched = resumeFixture("SIGNALED", exact, exact, { ...exact, payeeId: txHash });
  expect(await mismatched.resume(lookup)).toBeUndefined();
  expect(mismatched.readPayee).not.toHaveBeenCalled();
});

it.each([
  ["SIGNALED", "active"],
  ["PRUNED", "expired"],
  ["FULFILLED", "fulfilled"],
] as const)("reconciles an exact %s intent as %s", async (status, kind) => {
  const { resume, readPayee } = resumeFixture(status);
  expect(await resume(lookup)).toMatchObject({ kind });
  expect(readPayee).toHaveBeenCalledTimes(status === "SIGNALED" ? 1 : 0);
});

describe("Peer payment-account enrollment", () => {
  const caller = "0x1111111111111111111111111111111111111111";
  function enrollDriver(addresses: string[] = [caller]) {
    const signMessage = vi.fn(async () => "0xsig" as Hex);
    const driver = createPeerBuyerDriver({
      wallet: {
        account: { address: caller },
        signMessage,
        getChainId: async () => 8453,
        getAddresses: async () => addresses,
      } as unknown as WalletClient,
      publicClient: { chain: { id: 8453 } } as PublicClient,
    });
    return { driver, signMessage };
  }
  afterEach(() => {
    vi.restoreAllMocks();
  });
  const identity = (overrides: Record<string, unknown> = {}) => ({
    success: true,
    responseObject: {
      platform: "revolut",
      actionType: "register_revolut",
      typedDataValue: { callerAddress: caller.toUpperCase().replace("0X", "0x") },
      ...overrides,
    },
  });

  it("attests the capture to this wallet, then submits it unchanged with one signature", async () => {
    const attest = vi
      .spyOn(peerSdk, "apiRequestIdentityAttestation")
      .mockResolvedValue(identity() as never);
    const enroll = vi.spyOn(walletAuth, "peerEnrollIdentity").mockResolvedValue();
    const { driver } = enrollDriver();
    await driver.enroll!("revolut", { encryptedSessionMaterial: "sealed", params: {} });
    expect(attest).toHaveBeenCalledWith(
      { callerAddress: caller, encryptedSessionMaterial: "sealed", params: {} },
      "https://attestation-service.zkp2p.xyz",
      "revolut",
      "register_revolut",
    );
    expect(enroll).toHaveBeenCalledOnce();
    expect(enroll.mock.calls[0]![0]).toEqual(identity().responseObject);
    expect(enroll.mock.calls[0]![1]).toMatchObject({
      baseUrl: "https://api.zkp2p.xyz",
      audience: "peer-prod",
      address: caller,
    });
  });

  it.each([
    ["another rail", { platform: "wise" }],
    ["another action", { actionType: "transfer_revolut" }],
    ["another wallet", { typedDataValue: { callerAddress: recipient.replace("1", "4") } }],
  ])("never submits an attestation for %s", async (_name, overrides) => {
    vi.spyOn(peerSdk, "apiRequestIdentityAttestation").mockResolvedValue(
      identity(overrides) as never,
    );
    const enroll = vi.spyOn(walletAuth, "peerEnrollIdentity").mockResolvedValue();
    const { driver, signMessage } = enrollDriver();
    await expect(
      driver.enroll!("revolut", { encryptedSessionMaterial: "sealed", params: {} }),
    ).rejects.toThrow("provider_declined");
    expect(enroll).not.toHaveBeenCalled();
    expect(signMessage).not.toHaveBeenCalled();
  });

  it("asks no signature when the wallet changed, and enrolls no rail without an action", async () => {
    vi.spyOn(peerSdk, "apiRequestIdentityAttestation").mockResolvedValue(identity() as never);
    const enroll = vi.spyOn(walletAuth, "peerEnrollIdentity").mockResolvedValue();
    const changed = enrollDriver([other]);
    await expect(
      changed.driver.enroll!("revolut", { encryptedSessionMaterial: "sealed", params: {} }),
    ).rejects.toThrow("session_conflict");
    await expect(
      enrollDriver().driver.enroll!("zelle", { encryptedSessionMaterial: "s", params: {} }),
    ).rejects.toThrow("provider_declined");
    expect(enroll).not.toHaveBeenCalled();
  });
});
