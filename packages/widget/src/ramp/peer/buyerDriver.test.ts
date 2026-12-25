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
import {
  createPeerBuyerDriver,
  peerRecipientTransfer,
  intentPayee,
  signedIntentFields,
  signedReferralFees,
} from "./buyerDriver.js";
import { PeerContractWallet, PeerIdentityRequired } from "./onramp.js";
import { buildRampIntent } from "../availability/model.js";
import recorded from "./fixtures/usd-best-by-platform.json";
import * as walletAuth from "./walletAuth.js";
vi.mock("@zkp2p/sdk", { spy: true });
import { fetchPeerCapabilities, peerConfiguration } from "./discovery.js";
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
  signedPayee = false,
  /** An IntentFulfilled (and the buyer's USDC transfer) in the fulfill receipt. */
  fulfilled?: { amount: bigint; transfer?: bigint },
) {
  const config = peerConfiguration({ environment });
  const terms = checkpointTerms(config.escrow);
  const signalEvent = parseAbiItem(
    "event IntentSignaled(bytes32 indexed intentHash, address indexed escrow, uint256 indexed depositId, bytes32 paymentMethod, address owner, address to, uint256 amount, bytes32 fiatCurrency, uint256 conversionRate, uint256 timestamp, bytes32 groupId, address arbitrator)",
  );
  const fulfilledEvent = parseAbiItem(
    "event IntentFulfilled(bytes32 indexed intentHash, address indexed fundsTransferredTo, uint256 amount, address releasedBy)",
  );
  const params = signalEvent.inputs.filter((input) => !("indexed" in input && input.indexed));
  /** What Peer holds now: an order can close in Peer's own app after the resume. */
  const world: {
    status: IndexerIntent["status"];
    live: typeof live;
    fulfillTx: Hex;
    intentError?: Error;
  } = { status, live, fulfillTx: txHash };
  /** Receipts by hash; any other hash reads as the signal receipt. */
  const receipts = new Map<string, unknown>();
  const readPayee = vi.fn(async (_intentHash: string) => ({
    success: true,
    responseObject: { offchainId: "synthetic-handle" },
  }));
  const signMessage = vi.fn(async () => "0xsig" as Hex);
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
      ...(fulfilled
        ? [
            {
              address: config.orchestrator,
              topics: encodeEventTopics({
                abi: [fulfilledEvent],
                eventName: "IntentFulfilled",
                args: { intentHash: signalHash, fundsTransferredTo: recipient },
              }),
              data: encodeAbiParameters(
                fulfilledEvent.inputs.filter((input) => !("indexed" in input && input.indexed)),
                [fulfilled.amount, other],
              ),
            },
            transfer(
              config.settlement.asset_id as Address,
              recipient,
              fulfilled.transfer ?? fulfilled.amount,
            ),
          ]
        : []),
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
  /** Signal times of identical repeat buys the indexer lists too. */
  const repeats: bigint[] = [];
  const driver = createPeerBuyerDriver({
    environment,
    wallet: {
      account: { address: recipient },
      signMessage,
      getChainId: async () => 8453,
      getAddresses: async () => [recipient],
    } as unknown as WalletClient,
    publicClient: {
      chain: { id: 8453 },
      getCode: async () => undefined,
      async readContract() {
        return 3600n;
      },
      async waitForTransactionReceipt({ hash }: { hash: string }) {
        const found = receipts.get(hash);
        if (found instanceof Error) throw found;
        return found ?? receipt;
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
      get length() {
        return checkpoints.size;
      },
      key: (index) => [...checkpoints.keys()][index] ?? null,
    },
    resumeReads: {
      async intent() {
        if (world.intentError) throw world.intentError;
        return {
          ...world.live,
          referralFees: [],
          payerCommitment: "0x",
          takerWhitelisted: false,
          arbitrator: other,
        };
      },
      ...(signedPayee ? {} : { payee: readPayee }),
      async ownerIntents() {
        const row = {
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
          isExpired: world.status === "PRUNED",
          status: world.status,
          signalTxHash: txHash,
          fulfillTxHash: world.fulfillTx,
        };
        return [
          ...repeats.map((timestamp) => ({
            ...row,
            intentHash: `0x${"8".repeat(64)}`,
            signalTxHash: `0x${"7".repeat(64)}`,
            signalTimestamp: timestamp.toString(),
          })),
          row,
        ];
      },
    },
  });
  return {
    resume: driver.resume!,
    status: driver.status,
    revealPayee: driver.revealPayee!,
    fulfill: driver.fulfill,
    readPayee,
    signMessage,
    checkpoints,
    receipt,
    repeats,
    world,
    receipts,
  };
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
      // A failed attestation never reaches the wallet: it reads as Peer's refusal.
      await expect(fixture.fulfill(signalHash, proof)).rejects.toThrow("attestation_refused");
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
  const { resume, revealPayee, readPayee } = resumeFixture(status);
  const found = await resume(lookup);
  expect(found).toMatchObject({ kind });
  // Resume runs on load: it never reads the payee, which needs a wallet signature.
  expect(found).not.toHaveProperty("paymentRecipient");
  expect(readPayee).not.toHaveBeenCalled();
  if (status !== "SIGNALED") return;
  // Only the buyer's own action reads it, once.
  const handle = await revealPayee(signalHash);
  expect(handle).toBe("synthetic-handle");
  expect(readPayee).toHaveBeenCalledExactlyOnceWith(signalHash.toLowerCase());
  // Asked again: the same handle, never a second read.
  expect(await revealPayee(signalHash)).toBe(handle);
  expect(readPayee).toHaveBeenCalledOnce();
});

describe("a smart account's purchase, sent by a bundler through the EntryPoint", () => {
  const userOp = { from: other, to: "0x0000000071727De22E5E9d8BAf0edAc6f37da032" as Address };
  const closed = { ...exact, owner: "0x0000000000000000000000000000000000000000" as Address };

  it.each(["checkpoint", "signal transaction"] as const)("settles from its %s", async (source) => {
    const fixture = resumeFixture("FULFILLED", exact, exact, closed, undefined, false, {
      amount: 100000000n,
    });
    Object.assign(fixture.receipt, userOp);
    if (source === "signal transaction") fixture.checkpoints.clear();
    expect(await fixture.resume({ ...lookup, signalTx: txHash })).toEqual({
      kind: "fulfilled",
      intentHash: signalHash,
    });
    expect(await fixture.status(signalHash)).toBe("paid");
  });

  it.each([
    ["owner", { owner: other as Address }],
    ["deposit", { depositId: 2n }],
    ["amount", { amount: 99999999n }],
  ] as const)("rejects an event with another %s", async (_name, change) => {
    const fixture = resumeFixture("FULFILLED", exact, { ...exact, ...change }, closed);
    Object.assign(fixture.receipt, userOp);
    expect(await fixture.resume({ ...lookup, signalTx: txHash })).toBeUndefined();
  });

  it.each([
    ["owner", { owner: other as Address }],
    ["amount", { amount: 99999999n }],
  ] as const)("rejects another %s without a checkpoint too", async (_name, change) => {
    const fixture = resumeFixture("FULFILLED", exact, { ...exact, ...change }, closed);
    Object.assign(fixture.receipt, userOp);
    fixture.checkpoints.clear();
    expect(await fixture.resume({ ...lookup, signalTx: txHash })).toBeUndefined();
  });

  it("rejects an event another contract emitted", async () => {
    const fixture = resumeFixture("FULFILLED", exact, exact, closed);
    Object.assign(fixture.receipt, userOp);
    fixture.receipt.logs[0]!.address = other;
    expect(await fixture.resume({ ...lookup, signalTx: txHash })).toBeUndefined();
  });
});

describe("an order finished or closed in Peer's own app", () => {
  const closed = { ...exact, owner: "0x0000000000000000000000000000000000000000" as Address };
  const resumed = async (fulfilled?: { amount: bigint }) => {
    const fixture = resumeFixture("SIGNALED", exact, exact, exact, undefined, false, fulfilled);
    expect(await fixture.resume(lookup)).toMatchObject({ kind: "active" });
    expect(await fixture.status(signalHash)).toBe("pending");
    fixture.world.live = closed;
    return fixture;
  };

  it("reads a fulfillment sent from Peer's app as paid, with the widget's own checks", async () => {
    const fixture = await resumed({ amount: 100000000n });
    fixture.world.status = "FULFILLED";
    expect(await fixture.status(signalHash)).toBe("paid");
  });

  it("does not read a fulfillment for less than the reviewed USDC as paid", async () => {
    const fixture = await resumed({ amount: 99999999n });
    fixture.world.status = "FULFILLED";
    expect(await fixture.status(signalHash)).toBe("unknown");
  });

  it("reads one pruned in Peer (expired or cancelled there) as closed", async () => {
    const fixture = await resumed();
    fixture.world.status = "PRUNED";
    expect(await fixture.status(signalHash)).toBe("closed");
  });

  it("reads one closed that Peer's indexer has not labelled yet as settling", async () => {
    const fixture = await resumed();
    expect(await fixture.status(signalHash)).toBe("settling");
  });

  it("stays undecided when the intent cannot be read", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const fixture = await resumed();
      fixture.world.intentError = new Error("rpc down");
      expect(await fixture.status(signalHash)).toBe("unknown");
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("Peer intent read failed"));
    } finally {
      warn.mockRestore();
    }
  });

  it("settles from a separate fulfillment transaction, as Peer's app sends one", async () => {
    const fixture = await resumed({ amount: 100000000n });
    const outside = `0x${"6".repeat(64)}` as Hex;
    // The fulfillment's own receipt: the signal receipt's fulfillment logs only.
    fixture.receipts.set(outside, {
      ...fixture.receipt,
      logs: fixture.receipt.logs.slice(1),
    });
    fixture.world.status = "FULFILLED";
    fixture.world.fulfillTx = outside;
    expect(await fixture.status(signalHash)).toBe("paid");
  });

  it.each([
    ["holds no fulfillment of this intent", "foreign"],
    ["reverted", "reverted"],
    ["cannot be read", "unreadable"],
  ] as const)(
    "keeps settling, and asks again, while the named fulfillment %s",
    async (_name, kind) => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      try {
        const fixture = await resumed({ amount: 100000000n });
        const outside = `0x${"6".repeat(64)}` as Hex;
        if (kind === "foreign")
          fixture.receipts.set(outside, {
            ...fixture.receipt,
            logs: fixture.receipt.logs.slice(0, 1),
          });
        else if (kind === "reverted")
          fixture.receipts.set(outside, { ...fixture.receipt, status: "reverted" });
        else fixture.receipts.set(outside, new Error("timeout"));
        fixture.world.status = "FULFILLED";
        fixture.world.fulfillTx = outside;
        expect(await fixture.status(signalHash)).toBe("settling");
        // Not adopted: once the indexer names the right one, it settles.
        fixture.world.fulfillTx = txHash;
        expect(await fixture.status(signalHash)).toBe("paid");
      } finally {
        warn.mockRestore();
      }
    },
  );
});

describe("two identical buys in one submission window", () => {
  const repeatAt = exact.timestamp + 30n;
  function repeatFixture(repeatAfter?: number) {
    const fixture = resumeFixture("SIGNALED");
    fixture.repeats.push(repeatAt);
    if (repeatAfter !== undefined) {
      const key = `xochi:peer-buyer-binding:v1:${operationId}`;
      const own = JSON.parse(fixture.checkpoints.get(key)!);
      fixture.checkpoints.set(
        "xochi:peer-buyer-binding:v1:repeat",
        JSON.stringify({ ...own, after: repeatAfter, before: repeatAfter + 120_000 }),
      );
    }
    return fixture;
  }

  it("finds the one signaled before the repeat's own window opened", async () => {
    const { resume } = repeatFixture(approvedAfter + 20_000);
    expect(await resume(lookup)).toMatchObject({ kind: "active", intentHash: signalHash });
  });

  it.each([
    ["both windows cover both signals", approvedAfter + 1],
    ["no other checkpoint explains the second signal", undefined],
  ] as const)("stays in doubt when %s", async (_name, repeatAfter) => {
    expect(await repeatFixture(repeatAfter).resume(lookup)).toBeUndefined();
  });
});

describe("the payout check after a fulfillment", () => {
  // The reviewed receive is 100 USDC (lookup.receiveAtomic); signed fees may leave more.
  it.each([
    ["exactly the reviewed USDC", 100000000n, undefined, "paid"],
    ["more than reviewed (signed fees left the buyer more)", 100000001n, undefined, "paid"],
    ["less than reviewed", 99999999n, undefined, "unknown"],
    ["a transfer that differs from the fulfilled amount", 100000001n, 100000000n, "unknown"],
  ] as const)("reads %s", async (_name, amount, transferAmount, expected) => {
    const { resume, status } = resumeFixture("FULFILLED", exact, exact, exact, undefined, false, {
      amount,
      ...(transferAmount === undefined ? {} : { transfer: transferAmount }),
    });
    expect(await resume(lookup)).toMatchObject({ kind: "fulfilled" });
    expect(await status(signalHash)).toBe(expected);
  });
});

describe("resume from the purchase transaction, without a checkpoint", () => {
  // The owner's state: the summary kept the public signal transaction, but the
  // local checkpoint is gone.
  const closed = { ...exact, owner: "0x0000000000000000000000000000000000000000" as Address };

  it("reads an intent cancelled in Peer as over: closed on-chain, PRUNED in the indexer", async () => {
    const { resume, checkpoints } = resumeFixture("PRUNED", exact, exact, closed);
    checkpoints.clear();
    expect(await resume(lookup)).toBeUndefined();
    expect(await resume({ ...lookup, signalTx: txHash })).toEqual({ kind: "expired" });
  });

  it("finds an intent still open, and reads its on-chain payee only when asked", async () => {
    const { resume, revealPayee, readPayee, checkpoints } = resumeFixture("SIGNALED");
    checkpoints.clear();
    const found = await resume({ ...lookup, signalTx: txHash });
    expect(found).toMatchObject({ kind: "active", intentHash: signalHash });
    expect(found).not.toHaveProperty("paymentRecipient");
    expect(readPayee).not.toHaveBeenCalled();
    expect(await revealPayee(signalHash)).toBe("synthetic-handle");
  });

  it("never reopens an intent whose checkpoint was read and rejected", async () => {
    // Another payee than the reviewed one: the checkpoint path refuses it, and the
    // fallback must not show it either.
    const { resume } = resumeFixture("SIGNALED", exact, exact, {
      ...exact,
      payeeId: `0x${"9".repeat(64)}` as Hex,
    });
    expect(await resume({ ...lookup, signalTx: txHash })).toBeUndefined();
  });

  it.each([
    ["the indexer has not seen it close", "SIGNALED"],
    ["the indexer says it was released by hand", "MANUALLY_RELEASED"],
  ] as const)("stays unknown for a closed intent when %s", async (_name, status) => {
    const { resume, checkpoints } = resumeFixture(status as never, exact, exact, closed);
    checkpoints.clear();
    expect(await resume({ ...lookup, signalTx: txHash })).toBeUndefined();
  });

  it("stays unknown when the chain cannot be read", async () => {
    const down = Object.defineProperty({}, "owner", {
      enumerable: true,
      get() {
        throw new TypeError("Failed to fetch");
      },
    }) as unknown as typeof exact;
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { resume, checkpoints } = resumeFixture("PRUNED", exact, exact, down);
    checkpoints.clear();
    expect(await resume({ ...lookup, signalTx: txHash })).toBeUndefined();
    vi.restoreAllMocks();
  });

  it("ignores a transaction that is not a well-formed hash", async () => {
    const { resume, checkpoints } = resumeFixture("PRUNED", exact, exact, closed);
    checkpoints.clear();
    expect(await resume({ ...lookup, signalTx: "0x1234" })).toBeUndefined();
  });
});

it("reads a resumed payee with one wallet signature, only for an intent resume found", async () => {
  const fetch = vi.fn(async () =>
    Response.json({ success: true, responseObject: { offchainId: "@payee-handle" } }),
  );
  vi.stubGlobal("fetch", fetch);
  try {
    const { resume, revealPayee, signMessage } = resumeFixture(
      "SIGNALED",
      exact,
      exact,
      exact,
      undefined,
      true,
    );
    // Nothing found yet: no read and no prompt.
    expect(await revealPayee(signalHash)).toBeUndefined();
    await resume(lookup);
    expect(signMessage).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    expect(await revealPayee(`0x${"9".repeat(64)}`)).toBeUndefined();
    expect(await revealPayee(signalHash)).toBe("@payee-handle");
    expect(signMessage).toHaveBeenCalledOnce();
    expect(fetch).toHaveBeenCalledOnce();
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    // The owner's route, keyed by the intent: the maker route needs a Peer API key.
    expect(url).toBe(`https://api.zkp2p.xyz/v2/makers/intent/${signalHash.toLowerCase()}`);
    expect(init.method).toBe("GET");
    expect(Object.keys(init.headers as object).sort()).toEqual([
      "X-Peer-Wallet-Address",
      "X-Peer-Wallet-Expires",
      "X-Peer-Wallet-Signature",
    ]);
    expect((signMessage.mock.calls[0] as unknown as [{ message: string }])[0].message).toContain(
      `Target: /v2/makers/intent/${signalHash.toLowerCase()}`,
    );
    // Revealed once: asking again returns the same handle, with no read or prompt.
    expect(await revealPayee(signalHash)).toBe("@payee-handle");
    expect(signMessage).toHaveBeenCalledOnce();
    expect(fetch).toHaveBeenCalledOnce();
  } finally {
    vi.unstubAllGlobals();
  }
});

describe("Peer payment-account enrollment", () => {
  const caller = "0x1111111111111111111111111111111111111111";
  function enrollDriver(addresses: string[] = [caller], chainId = 8453, code?: Hex) {
    const signMessage = vi.fn(async () => "0xsig" as Hex);
    const driver = createPeerBuyerDriver({
      wallet: {
        account: { address: caller },
        signMessage,
        getChainId: async () => chainId,
        getAddresses: async () => addresses,
      } as unknown as WalletClient,
      publicClient: { chain: { id: 8453 }, getCode: async () => code } as unknown as PublicClient,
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

describe("Peer's signed service fee", () => {
  // Production, 2026-12-14: 5 USDC exact-token, fees.zkp2pFee 2.95%.
  const quoted = {
    amount: "5151983",
    conversionRate: "1",
    depositId: "7",
    recipient: "0x1111111111111111111111111111111111111111",
  };
  const peer = `0x${"5".repeat(40)}`;
  const signed = (intentData: Record<string, unknown>, top?: unknown) =>
    ({
      signedIntent: "0x",
      ...(top === undefined ? {} : { referralFees: top }),
      intentData,
    }) as walletAuth.PeerSignedIntent;
  const fee = (value: string, recipient = peer) => ({ recipient, fee: value });

  it("signals with Peer's fee when it leaves exactly the reviewed USDC", () => {
    expect(
      signedReferralFees(signed({ referralFees: [fee("29500000000000000")] }), quoted, 5000000n),
    ).toEqual([{ recipient: peer, fee: 29500000000000000n }]);
    // No fee, where the quote had none.
    expect(signedReferralFees(signed({}), quoted, 5151983n)).toEqual([]);
  });

  it.each([
    [
      "an added third-party fee",
      { referralFees: [fee("29500000000000000"), fee("1000000000000000", `0x${"7".repeat(40)}`)] },
    ],
    ["a larger fee", { referralFees: [fee("30000000000000000")] }],
    [
      "a zero-address recipient",
      { referralFees: [fee("29500000000000000", `0x${"0".repeat(40)}`)] },
    ],
    ["a malformed fee", { referralFees: [{ recipient: peer, fee: "2.95%" }] }],
    ["a different signed amount", { referralFees: [fee("29500000000000000")], amount: "5151984" }],
    [
      "a different signed recipient",
      { referralFees: [fee("29500000000000000")], recipientAddress: peer },
    ],
  ])("refuses %s before the wallet transaction", (_name, intentData) => {
    expect(() => signedReferralFees(signed(intentData), quoted, 5000000n)).toThrow("quote_changed");
  });

  it("accepts signed fees that leave the buyer more than reviewed, and logs the numbers", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      // Each entry is floored on its own: 2.5% + 0.45% delivers 1 atomic more.
      expect(
        signedReferralFees(
          signed({
            referralFees: [
              fee("25000000000000000"),
              fee("4500000000000000", `0x${"6".repeat(40)}`),
            ],
          }),
          quoted,
          5000000n,
        ),
      ).toHaveLength(2);
      expect(warn).toHaveBeenLastCalledWith(
        '[xochi-widget] Peer signed fees leave more than quoted {"amount":"5151983","receive":"5000000","delivered":"5000001","fees":["25000000000000000","4500000000000000"]}',
      );
      // No fee signed at all where the quote charged one: a changed response,
      // refused before the wallet (Peer's signature would not cover an empty list).
      expect(() => signedReferralFees(signed({}), quoted, 5000000n)).toThrow("quote_changed");
      expect(warn).toHaveBeenLastCalledWith(
        '[xochi-widget] Peer signed intent refused {"reason":"fee_list","amount":"5151983","receive":"5000000","delivered":"5151983","fees":[]}',
      );
    } finally {
      warn.mockRestore();
    }
  });

  it("refuses signed fees that leave the buyer less than reviewed, naming the numbers", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      // 3% signed where the quote charged 2.95%: 2577 atomic short of the reviewed USDC.
      expect(() =>
        signedReferralFees(signed({ referralFees: [fee("30000000000000000")] }), quoted, 5000000n),
      ).toThrow("quote_changed");
      expect(warn).toHaveBeenCalledWith(
        '[xochi-widget] Peer signed intent refused {"reason":"delivered","amount":"5151983","receive":"5000000","delivered":"4997424","fees":["30000000000000000"]}',
      );
    } finally {
      warn.mockRestore();
    }
  });

  it("still accepts the fees Peer signed for the owner's earlier live purchase", () => {
    // A regression guard, not the refusal's reproduction: the signalIntent calldata of
    // Base tx 0x99392db54c365ec548e108e012ed8db77fcaea499e46d7cf5d64d19e2ef207e5 leaves
    // exactly the reviewed 3 USDC. The refused session's values are unknown (the old
    // log named no numbers); the new log names them.
    expect(
      signedReferralFees(
        signed({
          referralFees: [
            { recipient: "0x0bC26FF515411396DD588Abd6Ef6846E04470227", fee: "29500000000000000" },
          ],
          amount: "3091190",
        }),
        { ...quoted, amount: "3091190" },
        3000000n,
      ),
    ).toEqual([
      { recipient: "0x0bC26FF515411396DD588Abd6Ef6846E04470227", fee: 29500000000000000n },
    ]);
  });

  it("signals with the signed intentData fees, not a differing top-level list", () => {
    // Peer signs intentData.referralFees; the top-level list is not what it signs
    // and may differ (here the request's `[]`). Requiring the two to agree refused
    // a valid signature after /v3/sign with "Quote changed".
    expect(
      signedReferralFees(
        signed({ referralFees: [fee("29500000000000000")] }, []),
        quoted,
        5000000n,
      ),
    ).toEqual([{ recipient: peer, fee: 29500000000000000n }]);
    // An empty signed list stays empty: a top-level fee is never picked over it.
    expect(
      signedReferralFees(
        signed({ referralFees: [] }, [fee("29500000000000000")]),
        quoted,
        5151983n,
      ),
    ).toEqual([]);
    // Read as no fee where the quote charged one: refused, never the top-level list.
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      expect(() =>
        signedReferralFees(
          signed({ referralFees: [] }, [fee("29500000000000000")]),
          quoted,
          5000000n,
        ),
      ).toThrow("quote_changed");
    } finally {
      warn.mockRestore();
    }
  });

  it("reads the top-level fee list only when intentData carries none, as Peer's SDK does", () => {
    expect(signedReferralFees(signed({}, [fee("29500000000000000")]), quoted, 5000000n)).toEqual([
      { recipient: peer, fee: 29500000000000000n },
    ]);
    // Its key order and address case are Peer's: carried as sent.
    expect(
      signedReferralFees(
        signed({}, [
          { fee: "29500000000000000", recipient: peer.toUpperCase().replace("0X", "0x") },
        ]),
        quoted,
        5000000n,
      ),
    ).toEqual([{ recipient: peer.toUpperCase().replace("0X", "0x"), fee: 29500000000000000n }]);
    // A top-level fee the reviewed amount does not leave room for is still refused.
    expect(() =>
      signedReferralFees(signed({}, [fee("30000000000000000")]), quoted, 5000000n),
    ).toThrow("quote_changed");
  });

  it("accepts a signed integer sent as a JSON number; refuses any other spelling", () => {
    expect(
      signedReferralFees(
        signed({
          referralFees: [fee("29500000000000000")],
          amount: 5151983,
          depositId: 7,
          conversionRate: 1,
        }),
        quoted,
        5000000n,
      ),
    ).toEqual([{ recipient: peer, fee: 29500000000000000n }]);
    // A JSON number past 2^53 was rounded by JSON.parse: never trusted, even when equal.
    const big = { ...quoted, conversionRate: "1000000000000000000" };
    expect(() =>
      signedReferralFees(
        signed({ referralFees: [fee("29500000000000000")], conversionRate: 1e18 }),
        big,
        5000000n,
      ),
    ).toThrow("quote_changed");
    expect(
      signedReferralFees(
        signed({ referralFees: [fee("29500000000000000")], conversionRate: "1000000000000000000" }),
        big,
        5000000n,
      ),
    ).toEqual([{ recipient: peer, fee: 29500000000000000n }]);
    for (const amount of [5151983.5, -5151983, "05151983", "5151983.0", "0x4e9c6f", "", "-5151983"])
      expect(() =>
        signedReferralFees(
          signed({ referralFees: [fee("29500000000000000")], amount }),
          quoted,
          5000000n,
        ),
      ).toThrow("quote_changed");
  });

  it("names the failed check in a bounded log line, never a value", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      expect(() =>
        signedReferralFees(
          signed({ referralFees: [fee("29500000000000000")], depositId: "8" }),
          quoted,
          5000000n,
        ),
      ).toThrow("quote_changed");
      // One plain string: a collapsed console object hid the reason in the field.
      expect(warn).toHaveBeenCalledWith(
        '[xochi-widget] Peer signed intent refused {"reason":"deposit"}',
      );
    } finally {
      warn.mockRestore();
    }
  });
});

describe("Peer's intent payee answer", () => {
  const expected = { payeeId: `0x${"c6".repeat(32)}`, rail: "revolut" };
  it("reads the handle, and checks any payee hash or rail Peer names", () => {
    expect(intentPayee({ responseObject: { offchainId: "mfdroo" } }, expected)).toBe("mfdroo");
    expect(
      intentPayee(
        {
          responseObject: {
            offchainId: "mfdroo",
            hashedOnchainId: expected.payeeId.toUpperCase().replace("0X", "0x"),
            processorName: "revolut",
          },
        },
        expected,
      ),
    ).toBe("mfdroo");
  });
  it.each([
    ["another payee hash", { offchainId: "x", hashedOnchainId: `0x${"4".repeat(64)}` }],
    ["another rail", { offchainId: "x", processorName: "wise" }],
    ["a non-string hash", { offchainId: "x", hashedOnchainId: 7 }],
    ["no handle", { telegramUsername: "x" }],
    ["a non-string handle", { offchainId: 7 }],
  ])("refuses %s", (_name, row) => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(intentPayee({ responseObject: row }, expected)).toBeUndefined();
    vi.restoreAllMocks();
  });
  it("logs why it refused, with key names only", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      intentPayee({ responseObject: { offchainId: "secret", processorName: "wise" } }, expected);
      intentPayee(
        { responseObject: { offchainId: "secret", hashedOnchainId: `0x${"4".repeat(64)}` } },
        expected,
      );
      intentPayee({ responseObject: [{ offchainId: "secret" }] }, expected);
      expect(warn.mock.calls).toEqual([
        [
          '[xochi-widget] Peer intent payee refused {"reason":"rail_mismatch","keys":["offchainId","processorName"]}',
        ],
        [
          '[xochi-widget] Peer intent payee refused {"reason":"payee_mismatch","keys":["offchainId","hashedOnchainId"]}',
        ],
        ['[xochi-widget] Peer intent payee refused {"reason":"shape","keys":[]}'],
      ]);
      expect(JSON.stringify(warn.mock.calls)).not.toContain("secret");
    } finally {
      warn.mockRestore();
    }
  });
  it("refuses an answer without a response object", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    for (const json of [undefined, null, {}, { responseObject: "mfdroo" }])
      expect(intentPayee(json, expected)).toBeUndefined();
    vi.restoreAllMocks();
  });
});

describe("Peer's /v3/sign signature fields", () => {
  const signature = `0x${"ab".repeat(65)}` as const;
  // The shape Peer's SDK reads (SignIntentV3ResponseObject): the payee is not in it,
  // since curator reveals a payee only to the intent's owner, after the signal.
  const live = {
    signedIntent: signature,
    intentData: {
      signatureExpiration: "1766400000",
      payerCommitment: "0x",
      referralFees: [{ recipient: `0x${"5".repeat(40)}`, fee: "29500000000000000" }],
      amount: "5151983",
      conversionRate: "997500000000000000",
      depositId: "11452",
      recipientAddress: "0x1111111111111111111111111111111111111111",
    },
  } as walletAuth.PeerSignedIntent;

  it("accepts Peer's response without a payee handle", () => {
    expect(signedIntentFields(live)).toEqual({
      signature,
      expiration: "1766400000",
      payerCommitment: "0x",
    });
    expect(signedIntentFields({ ...live, offchainId: null })).not.toHaveProperty("offchainId");
  });

  it("reads the expiration where the SDK does, as a string or a safe JSON number", () => {
    const top = { ...live, intentData: { ...live.intentData, signatureExpiration: undefined } };
    expect(signedIntentFields({ ...top, signatureExpiration: "42" }).expiration).toBe("42");
    expect(
      signedIntentFields({
        ...live,
        intentData: { ...live.intentData, signatureExpiration: 1766400000 },
      }).expiration,
    ).toBe("1766400000");
  });

  it("keeps a payee handle Peer did send, and a payer commitment", () => {
    const fields = signedIntentFields({
      ...live,
      offchainId: "mfdroo",
      intentData: { ...live.intentData, payerCommitment: "0xabcd" },
    });
    expect(fields).toMatchObject({ offchainId: "mfdroo", payerCommitment: "0xabcd" });
  });

  it.each([
    ["signedIntent", { signedIntent: "0x" }],
    ["signedIntent", { signedIntent: "0xabc" }],
    ["signedIntent", { signedIntent: undefined }],
    ["signatureExpiration", { intentData: { ...live.intentData, signatureExpiration: "0" } }],
    ["signatureExpiration", { intentData: { ...live.intentData, signatureExpiration: 1.5 } }],
    ["signatureExpiration", { intentData: { ...live.intentData, signatureExpiration: 2 ** 60 } }],
    ["signatureExpiration", { intentData: { ...live.intentData, signatureExpiration: "-1" } }],
    ["payerCommitment", { intentData: { ...live.intentData, payerCommitment: undefined } }],
    ["payerCommitment", { intentData: { ...live.intentData, payerCommitment: "0xabc" } }],
    ["offchainId", { offchainId: "x".repeat(513) }],
    ["offchainId", { offchainId: 7 }],
  ])("refuses a bad %s and logs the field as plain text", (field, change) => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      expect(() =>
        signedIntentFields({ ...live, ...change } as unknown as walletAuth.PeerSignedIntent),
      ).toThrow("quote_changed");
      expect(warn).toHaveBeenCalledExactlyOnceWith(
        `[xochi-widget] Peer signed intent refused {"reason":"signature_fields","field":"${field}"}`,
      );
    } finally {
      warn.mockRestore();
    }
  });
});

describe("Peer request auth in the driver", () => {
  const caller = "0x1111111111111111111111111111111111111111";
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });
  /** A real quote, then the driver's own `/v3/sign` call against a stubbed Peer. */
  async function signal(options: {
    rail?: string;
    peer?: { status: number; errorCode?: string };
    chainId?: number;
    code?: Hex;
    /** The wallet's answer to Peer's request signature; resolves by default. */
    sign?: () => Promise<Hex>;
    /** A transport failure instead of Peer's answer. */
    transport?: Error;
  }) {
    const config = peerConfiguration();
    const intent = buildRampIntent({
      direction: "onramp",
      amount: "25000000",
      currency: "USD",
      recipient: caller,
      settlement: config.settlement,
    });
    const rail = options.rail ?? "wise";
    const source = recorded.responseObject.platformQuotes.find((row) => row.platform === rail)!;
    const terms = {
      ...source.bestQuote!,
      intent: {
        ...source.bestQuote!.intent,
        toAddress: caller,
        depositId: 123,
        escrowAddress: config.escrow,
        payeeDetails: `0x${"3".repeat(64)}`,
      },
    };
    const expiry = new Date(Date.now() + 20_000).toISOString();
    const raw = {
      ...recorded,
      responseObject: {
        ...recorded.responseObject,
        quoteExpiresAt: expiry,
        platformQuotes: [{ ...source, bestQuote: terms }],
      },
    };
    const reads = {
      bestByPlatform: async () => raw,
      quote: async () => ({
        ...recorded,
        responseObject: {
          ...recorded.responseObject,
          quoteExpiresAt: expiry,
          platformQuotes: undefined,
          quotes: [terms],
        },
      }),
    };
    const { offers } = await fetchPeerCapabilities(intent, { reads });
    const signMessage = vi.fn(options.sign ?? (async () => "0xsig" as Hex));
    const fetch = vi.fn(async () => {
      if (options.transport) throw options.transport;
      return Response.json(
        { success: false, errorCode: options.peer?.errorCode },
        { status: options.peer?.status ?? 500 },
      );
    });
    vi.stubGlobal("fetch", fetch);
    const driver = createPeerBuyerDriver({
      wallet: {
        account: { address: caller },
        signMessage,
        getChainId: async () => options.chainId ?? 8453,
        getAddresses: async () => [caller],
      } as unknown as WalletClient,
      publicClient: {
        chain: { id: 8453 },
        getCode: async () => options.code,
      } as unknown as PublicClient,
      reads,
      resumeStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    });
    const quote = await driver.quote(intent, offers[0]!);
    const stages: string[] = [];
    const error = await quote
      .signal((stage) => stages.push(stage))
      .then(
        () => undefined,
        (e: unknown) => e,
      );
    return { error, signMessage, fetch, stages };
  }

  it("asks for enrollment on 403 intent_identity_required, after one Peer signature", async () => {
    const { error, signMessage, fetch } = await signal({
      peer: { status: 403, errorCode: "intent_identity_required" },
    });
    expect(error).toBeInstanceOf(PeerIdentityRequired);
    expect(signMessage).toHaveBeenCalledOnce();
    expect(fetch).toHaveBeenCalledOnce();
  });

  it.each([
    ["401 wallet_auth_invalid", { status: 401, errorCode: "wallet_auth_invalid" }],
    ["403 intent_caller_not_linked", { status: 403, errorCode: "intent_caller_not_linked" }],
    ["429", { status: 429 }],
    [
      "409 intent_open_limit_reached_identity",
      { status: 409, errorCode: "intent_open_limit_reached_identity" },
    ],
  ])("declines on %s", async (_name, peer) => {
    const { error } = await signal({ peer });
    expect(error).toMatchObject({ code: "provider_declined" });
  });

  it("reads the user's own no to Peer's signature as a decline, before any request", async () => {
    const { error, fetch, stages } = await signal({
      sign: async () => {
        throw Object.assign(new Error("User rejected the request."), { code: 4001 });
      },
    });
    expect(error).toMatchObject({ code: "approval_rejected" });
    expect(fetch).not.toHaveBeenCalled();
    expect(stages).toEqual(["sign"]);
  });

  it("reads an unreachable Peer as a timeout, not a refusal", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { error } = await signal({ transport: new TypeError("Failed to fetch") });
    expect(error).toMatchObject({ code: "provider_timeout" });
    expect(warn).toHaveBeenCalledWith("[xochi-widget] Peer /v3/sign failed", { kind: "timeout" });
  });

  it("logs Peer's refusal by status and code only", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { error } = await signal({ peer: { status: 401, errorCode: "wallet_auth_invalid" } });
    expect(error).toMatchObject({ code: "provider_declined" });
    expect(warn).toHaveBeenCalledWith("[xochi-widget] Peer /v3/sign failed", {
      status: 401,
      code: "wallet_auth_invalid",
    });
  });

  it("declines, not enrolls, a rail without a standalone identity action", async () => {
    const { error } = await signal({
      rail: "zelle",
      peer: { status: 403, errorCode: "intent_identity_required" },
    });
    expect(error).toMatchObject({ code: "provider_declined" });
  });

  it("asks no Peer signature on the wrong chain", async () => {
    const { error, signMessage, fetch } = await signal({ chainId: 1 });
    expect(error).toMatchObject({ code: "session_conflict" });
    expect(signMessage).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("stops a contract wallet before any Peer signature; an EIP-7702 account signs", async () => {
    const contract = await signal({ code: "0x6080604052" });
    expect(contract.error).toBeInstanceOf(PeerContractWallet);
    expect(contract.signMessage).not.toHaveBeenCalled();
    expect(contract.fetch).not.toHaveBeenCalled();
    const delegated = await signal({
      code: `0xef0100${"2".repeat(40)}`,
      peer: { status: 403, errorCode: "intent_identity_required" },
    });
    expect(delegated.error).toBeInstanceOf(PeerIdentityRequired);
  });
});

const cancelMarks = (stored: Map<string, string>) =>
  [...stored.keys()].filter((key) => key.startsWith("xochi:peer-buyer-cancel:"));

describe("Peer signal without a payee in /v3/sign", () => {
  const caller = "0x1111111111111111111111111111111111111111";
  const intentHash = `0x${"7".repeat(64)}` as Hex;
  const payeeId = `0x${"3".repeat(64)}`;
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  /**
   * A real quote, Peer's `/v3/sign` answered in the SDK's response shape (no
   * `offchainId`), and a Base receipt carrying the matching `IntentSignaled`.
   */
  async function signalWithoutPayee(options: {
    /** Peer's answers to the payee read, in order; the last repeats. */
    payee: { status: number; offchainId?: string; errorCode?: string; row?: object }[];
    /** The payee the intent recorded on-chain; the quote's by default. */
    livePayee?: string;
    /** Holds the wallet's answer to the payee read's signature until released. */
    holdRead?: Promise<void>;
    /** Indexer reads before Peer's indexer lists the intent; never by default. */
    indexedAfter?: number;
    /** The intent read fails at signal time. */
    liveFails?: boolean;
    /** A payee handle `/v3/sign` carries. */
    signedPayee?: string;
    /** Browser storage shared with an earlier page (a reload). */
    stored?: Map<string, string>;
    /** When "Check status" replaces an unanswered read. */
    supersedeMs?: number;
  }) {
    const chain = {
      livePayee: options.livePayee ?? payeeId,
      liveFails: options.liveFails ?? false,
      liveOwner: caller as string,
      sendFails: undefined as Error | undefined,
      indexerReads: 0,
    };
    const config = peerConfiguration();
    const intent = buildRampIntent({
      direction: "onramp",
      amount: "25000000",
      currency: "USD",
      recipient: caller,
      settlement: config.settlement,
    });
    const source = recorded.responseObject.platformQuotes.find((row) => row.platform === "wise")!;
    const terms = {
      ...source.bestQuote!,
      intent: {
        ...source.bestQuote!.intent,
        toAddress: caller,
        depositId: 123,
        escrowAddress: config.escrow,
        payeeDetails: payeeId,
      },
    };
    const expiry = new Date(Date.now() + 20_000).toISOString();
    const reads = {
      bestByPlatform: async () => ({
        ...recorded,
        responseObject: {
          ...recorded.responseObject,
          quoteExpiresAt: expiry,
          platformQuotes: [{ ...source, bestQuote: terms }],
        },
      }),
      quote: async () => ({
        ...recorded,
        responseObject: {
          ...recorded.responseObject,
          quoteExpiresAt: expiry,
          platformQuotes: undefined,
          quotes: [terms],
        },
      }),
    };
    const { offers } = await fetchPeerCapabilities(intent, { reads });
    const amount = BigInt(terms.signalIntentAmount);
    // Peer's service fee as one signed 18-decimal fraction leaving exactly the reviewed USDC.
    const withheld = amount - BigInt(terms.tokenAmount);
    const fee = (withheld * 10n ** 18n + amount - 1n) / amount;
    const requests: string[] = [];
    let payeeReads = 0;
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      const path = new URL(url).pathname;
      requests.push(`${init?.method ?? "GET"} ${path}`);
      if (path === "/v3/sign")
        return Response.json({
          success: true,
          responseObject: {
            signedIntent: `0x${"ab".repeat(65)}`,
            ...(options.signedPayee ? { offchainId: options.signedPayee } : {}),
            intentData: {
              signatureExpiration: "1766400000",
              payerCommitment: "0x",
              referralFees: [{ recipient: `0x${"5".repeat(40)}`, fee: fee.toString() }],
              amount: terms.signalIntentAmount,
              conversionRate: terms.conversionRate,
              depositId: "123",
              recipientAddress: caller,
            },
          },
        });
      const payee = options.payee[Math.min(payeeReads++, options.payee.length - 1)]!;
      return Response.json(
        {
          success: payee.status === 200,
          ...(payee.errorCode ? { errorCode: payee.errorCode } : {}),
          responseObject: payee.row ?? { offchainId: payee.offchainId },
        },
        { status: payee.status },
      );
    });
    const { Zkp2pClient: SDK } = await vi.importActual<typeof peerSdk>("@zkp2p/sdk");
    vi.spyOn(peerSdk, "Zkp2pClient").mockImplementation(
      class extends SDK {
        constructor(...args: ConstructorParameters<typeof SDK>) {
          super(...args);
          this.signalIntent.prepare = (async () => ({
            to: config.orchestrator as Address,
            data: "0x" as const,
            value: 0n,
            chainId: 8453,
          })) as never;
          this.cancelIntent.prepare = (async ({ intentHash: hash }: { intentHash: Hex }) => {
            cancelPrepared.push(hash);
            return {
              to: config.orchestrator as Address,
              data: "0xca" as const,
              value: 0n,
              chainId: 8453,
            };
          }) as never;
        }
      } as never,
    );
    const signalEvent = parseAbiItem(
      "event IntentSignaled(bytes32 indexed intentHash, address indexed escrow, uint256 indexed depositId, bytes32 paymentMethod, address owner, address to, uint256 amount, bytes32 fiatCurrency, uint256 conversionRate, uint256 timestamp, bytes32 groupId, address arbitrator)",
    );
    const params = signalEvent.inputs.filter((input) => !("indexed" in input && input.indexed));
    const timestamp = BigInt(Math.floor(Date.now() / 1000));
    const receipt = {
      status: "success",
      blockNumber: 9n,
      logs: [
        {
          address: config.orchestrator,
          topics: encodeEventTopics({
            abi: [signalEvent],
            eventName: "IntentSignaled",
            args: { intentHash, escrow: config.escrow as Address, depositId: 123n },
          }),
          data: encodeAbiParameters(params, [
            config.rails.wise.paymentMethodHash as Hex,
            caller,
            caller,
            amount,
            resolveFiatCurrencyBytes32("USD") as Hex,
            BigInt(terms.conversionRate),
            timestamp,
            `0x${"0".repeat(64)}`,
            other,
          ]),
          blockNumber: 9n,
          blockHash: `0x${"9".repeat(64)}`,
          logIndex: 0,
          transactionHash: `0x${"8".repeat(64)}`,
          transactionIndex: 0,
          removed: false,
        },
      ],
    };
    let signatures = 0;
    const sent: { to: Address; data: Hex }[] = [];
    const stored = options.stored ?? new Map<string, string>();
    const cancelPrepared: Hex[] = [];
    const driver = createPeerBuyerDriver({
      wallet: {
        account: { address: caller },
        signMessage: async ({ message }: { message: string }) => {
          signatures++;
          if (message.includes("Method: GET")) await options.holdRead;
          return "0xsig" as Hex;
        },
        sendTransaction: async ({ to, data }: { to: Address; data: Hex }) => {
          if (data === "0xca" && chain.sendFails) throw chain.sendFails;
          sent.push({ to, data });
          return `0x${"8".repeat(64)}` as Hex;
        },
        getChainId: async () => 8453,
        getAddresses: async () => [caller],
      } as unknown as WalletClient,
      publicClient: {
        chain: { id: 8453 },
        getCode: async () => undefined,
        waitForTransactionReceipt: async () => receipt,
        readContract: async () => 3600n,
      } as unknown as PublicClient,
      reads,
      resumeStorage: {
        getItem: (key: string) => stored.get(key) ?? null,
        setItem: (key: string, value: string) => {
          stored.set(key, value);
        },
        removeItem: (key: string) => {
          stored.delete(key);
        },
      },
      payeeIndexWaitMs: [0, 0],
      payeeTimeoutMs: 50,
      payeeSupersedeMs: options.supersedeMs ?? 60_000,
      resumeReads: {
        ownerIntents: async () => {
          if (options.indexedAfter === -1) throw new Error("indexer down");
          return ++chain.indexerReads > (options.indexedAfter ?? Infinity)
            ? [{ intentHash } as never]
            : [];
        },
        intent: async () => {
          if (chain.liveFails) throw new Error("rpc unavailable");
          return {
            to: caller,
            escrow: config.escrow,
            depositId: 123n,
            amount,
            conversionRate: BigInt(terms.conversionRate),
            paymentMethod: config.rails.wise.paymentMethodHash,
            fiatCurrency: resolveFiatCurrencyBytes32("USD"),
            payeeId: chain.livePayee as Hex,
            owner: chain.liveOwner,
            timestamp,
          };
        },
      },
    });
    const quote = await driver.quote(intent, offers[0]!);
    const stages: string[] = [];
    const result = await quote.signal((stage) => stages.push(stage));
    return {
      result,
      requests,
      signatures: () => signatures,
      stages,
      chain,
      reveal: () => driver.revealPayee!(intentHash),
      cancel: (onSent?: () => void) => driver.cancel!(intentHash, onSent),
      sent,
      cancelPrepared,
      stored,
      status: () => driver.status(intentHash),
    };
  }

  it("signals, then reads the payee as the intent's owner", async () => {
    const { result, requests, signatures, stages } = await signalWithoutPayee({
      payee: [{ status: 200, offchainId: "payee-handle" }],
      indexedAfter: 0,
    });
    expect(result).toMatchObject({ intentHash, paymentRecipient: "payee-handle" });
    expect(requests).toEqual(["POST /v3/sign", `GET /v2/makers/intent/${intentHash}`]);
    // Peer's request signature, then the owner's payee read, which follows the
    // confirmation on its own (no click) under its own stage.
    expect(signatures()).toBe(2);
    expect(stages).toEqual(["sign", "send", "confirm", "reveal"]);
  });

  it("waits, without signing, for Peer's indexer to list the intent, then signs once", async () => {
    const { result, requests, signatures, chain } = await signalWithoutPayee({
      payee: [{ status: 200, offchainId: "payee-handle" }],
      indexedAfter: 2,
    });
    expect(result).toMatchObject({ paymentRecipient: "payee-handle" });
    expect(chain.indexerReads).toBe(3);
    expect(requests.filter((r) => r.startsWith("GET"))).toHaveLength(1);
    expect(signatures()).toBe(2);
  });

  it("never resends a refused read: Peer spends each signature once", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { result, requests, signatures, reveal } = await signalWithoutPayee({
      payee: [{ status: 404 }, { status: 200, offchainId: "payee-handle" }],
    });
    expect(result).not.toHaveProperty("paymentRecipient");
    expect(requests.filter((r) => r.startsWith("GET"))).toHaveLength(1);
    expect(signatures()).toBe(2);
    expect(warn).toHaveBeenCalledWith(
      '[xochi-widget] Peer payee read failed {"status":404,"code":null}',
    );
    // The buyer's own "Check status": one new signed read.
    expect(await reveal()).toBe("payee-handle");
    expect(signatures()).toBe(3);
  });

  it("shows nothing when Peer's answer names another payee than the intent", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { result, requests } = await signalWithoutPayee({
      payee: [
        {
          status: 200,
          row: { offchainId: "someone-else", hashedOnchainId: `0x${"4".repeat(64)}` },
        },
      ],
    });
    expect(result).not.toHaveProperty("paymentRecipient");
    expect(requests).toContain(`GET /v2/makers/intent/${intentHash}`);
    expect(warn).toHaveBeenCalledWith(
      '[xochi-widget] Peer intent payee refused {"reason":"payee_mismatch","keys":["offchainId","hashedOnchainId"]}',
    );
  });

  it("logs Peer refusing a wallet that does not own the intent", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { result } = await signalWithoutPayee({
      payee: [{ status: 403, errorCode: "intent_owner_is_not_linked_to_the_authenticated_caller" }],
    });
    expect(result).not.toHaveProperty("paymentRecipient");
    expect(warn).toHaveBeenCalledWith(
      '[xochi-widget] Peer payee read failed {"status":403,"code":"intent_owner_is_not_linked_to_the_authenticated_caller"}',
    );
  });

  it("shows no payee, and reads none, when the intent recorded another one", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { result, requests, signatures, stages, reveal } = await signalWithoutPayee({
      payee: [{ status: 200, offchainId: "payee-handle" }],
      livePayee: `0x${"4".repeat(64)}`,
    });
    expect(result.intentHash).toBe(intentHash);
    expect(result).not.toHaveProperty("paymentRecipient");
    expect(requests).toEqual(["POST /v3/sign"]);
    expect(signatures()).toBe(1);
    expect(stages).not.toContain("reveal");
    expect(warn).toHaveBeenCalledWith("[xochi-widget] Peer intent payee differs from the quote");
    expect(await reveal()).toBeUndefined();
  });

  it("verifies the on-chain payee on Check status when the intent read failed at signal", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { result, requests, signatures, chain, reveal } = await signalWithoutPayee({
      payee: [{ status: 200, offchainId: "payee-handle" }],
      liveFails: true,
    });
    expect(result).not.toHaveProperty("paymentRecipient");
    expect(requests).toEqual(["POST /v3/sign"]);
    expect(warn).toHaveBeenCalledWith('[xochi-widget] Peer intent read failed {"kind":"Error"}');
    chain.liveFails = false;
    expect(await reveal()).toBe("payee-handle");
    expect(signatures()).toBe(2);
  });

  it("shows nothing on Check status when the late intent read finds another payee", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { chain, requests, reveal } = await signalWithoutPayee({
      payee: [{ status: 200, offchainId: "payee-handle" }],
      liveFails: true,
    });
    chain.liveFails = false;
    chain.livePayee = `0x${"4".repeat(64)}`;
    expect(await reveal()).toBeUndefined();
    expect(await reveal()).toBeUndefined();
    expect(requests).toEqual(["POST /v3/sign"]);
    expect(warn).toHaveBeenCalledWith("[xochi-widget] Peer intent payee differs from the quote");
  });

  it("shows a payee /v3/sign carried only once the intent's payee is verified", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const signed = await signalWithoutPayee({ payee: [{ status: 500 }], signedPayee: "carried" });
    expect(signed.result).toMatchObject({ paymentRecipient: "carried" });
    expect(signed.signatures()).toBe(1);
    // The intent read failed: nothing yet; Check status verifies, with no signature.
    const late = await signalWithoutPayee({
      payee: [{ status: 500 }],
      signedPayee: "carried",
      liveFails: true,
    });
    expect(late.result).not.toHaveProperty("paymentRecipient");
    late.chain.liveFails = false;
    expect(await late.reveal()).toBe("carried");
    expect(late.signatures()).toBe(1);
    expect(late.requests).toEqual(["POST /v3/sign"]);
    // Another payee on chain: the carried handle is never shown.
    const other = await signalWithoutPayee({
      payee: [{ status: 500 }],
      signedPayee: "carried",
      liveFails: true,
    });
    other.chain.liveFails = false;
    other.chain.livePayee = `0x${"4".repeat(64)}`;
    expect(await other.reveal()).toBeUndefined();
    expect(warn).toHaveBeenCalledWith("[xochi-widget] Peer intent payee differs from the quote");
  });

  it("logs an indexer outage and still signs the read once", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { result, signatures } = await signalWithoutPayee({
      payee: [{ status: 200, offchainId: "payee-handle" }],
      indexedAfter: -1,
    });
    expect(result).toMatchObject({ paymentRecipient: "payee-handle" });
    expect(signatures()).toBe(2);
    expect(warn).toHaveBeenCalledWith('[xochi-widget] Peer indexer read failed {"kind":"Error"}');
  });

  it("replaces a read the wallet dropped once it is stale, on the buyer's click", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { result, signatures, reveal } = await signalWithoutPayee({
      payee: [{ status: 200, offchainId: "payee-handle" }],
      holdRead: new Promise<void>(() => {}),
      supersedeMs: 0,
    });
    expect(result).not.toHaveProperty("paymentRecipient");
    expect(signatures()).toBe(2);
    void reveal();
    await vi.waitFor(() => expect(signatures()).toBe(3));
  });

  it("does not hold the checkout on an unanswered read, nor prompt again for it", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    let answer!: () => void;
    const holdRead = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const { result, signatures, reveal } = await signalWithoutPayee({
      payee: [{ status: 200, offchainId: "payee-handle" }],
      holdRead,
    });
    expect(result).not.toHaveProperty("paymentRecipient");
    expect(warn).toHaveBeenCalledWith('[xochi-widget] Peer payee read failed {"kind":"timeout"}');
    // "Check status" while the prompt is still open joins the same read.
    const pending = reveal();
    expect(signatures()).toBe(2);
    answer();
    expect(await pending).toBe("payee-handle");
    // And after it answered: the handle, no new prompt.
    expect(await reveal()).toBe("payee-handle");
    expect(signatures()).toBe(2);
  });
  it("cancels an intent this wallet owns with one transaction to the orchestrator", async () => {
    const { cancel, sent, cancelPrepared } = await signalWithoutPayee({
      payee: [{ status: 200, offchainId: "payee-handle" }],
    });
    const before = sent.length;
    let sentAt = -1;
    await cancel(() => {
      sentAt = sent.length;
    });
    // Reported just before the wallet may broadcast: the point of no return.
    expect(sentAt).toBe(before);
    expect(cancelPrepared).toEqual([intentHash]);
    expect(sent.slice(before)).toEqual([{ to: peerConfiguration().orchestrator, data: "0xca" }]);
  });

  it("never cancels an intent another wallet owns", async () => {
    const { cancel, chain, sent, cancelPrepared } = await signalWithoutPayee({
      payee: [{ status: 200, offchainId: "payee-handle" }],
    });
    chain.liveOwner = other;
    await expect(cancel()).rejects.toThrow("invalid_request");
    chain.liveOwner = "";
    const before = sent.length;
    await expect(cancel()).rejects.toThrow("invalid_request");
    expect(cancelPrepared).toEqual([]);
    expect(sent.length).toBe(before);
  });
  it("marks a cancel before the wallet can broadcast, and then reveals no payee", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { cancel, stored, sent, reveal, chain } = await signalWithoutPayee({
      payee: [{ status: 503 }, { status: 200, offchainId: "payee-handle" }],
    });
    let markedAtSend = false;
    const before = sent.length;
    await cancel(() => {
      markedAtSend = cancelMarks(stored).length === 1 && sent.length === before;
    });
    expect(markedAtSend).toBe(true);
    // The marker holds a digest, never the intent hash.
    const [key] = cancelMarks(stored);
    expect(key).toMatch(/^xochi:peer-buyer-cancel:v1:0x[0-9a-f]{64}$/);
    expect(key).not.toContain(intentHash.slice(2));
    chain.liveFails = false;
    expect(await reveal()).toBeUndefined();
  });

  it("keeps the marker unless the user refused, so a reload never shows how to pay", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const refused = await signalWithoutPayee({ payee: [{ status: 503 }] });
    refused.chain.sendFails = Object.assign(new Error("User rejected the request."), {
      code: 4001,
    });
    await expect(refused.cancel()).rejects.toThrow("User rejected");
    expect(cancelMarks(refused.stored)).toEqual([]);

    const lost = await signalWithoutPayee({
      payee: [{ status: 503 }, { status: 200, offchainId: "payee-handle" }],
    });
    lost.chain.sendFails = new Error("relay timeout");
    await expect(lost.cancel()).rejects.toThrow("relay timeout");
    expect(cancelMarks(lost.stored)).toHaveLength(1);
    expect(await lost.reveal()).toBeUndefined();
    // Never "pending" again: that would put the intent back at its payment step.
    expect(await lost.status()).toBe("unknown");

    // A reload: a fresh driver over the same browser storage reads no payee.
    const reloaded = await signalWithoutPayee({
      payee: [{ status: 200, offchainId: "payee-handle" }],
      stored: lost.stored,
    });
    expect(reloaded.result).not.toHaveProperty("paymentRecipient");
    expect(reloaded.requests.filter((r) => r.startsWith("GET"))).toEqual([]);
    expect(await reloaded.reveal()).toBeUndefined();
  });
});

describe("Peer enrollment wallet checks", () => {
  const caller = "0x1111111111111111111111111111111111111111";
  afterEach(() => {
    vi.restoreAllMocks();
  });
  function driverOn(chainId: number, code?: Hex) {
    const signMessage = vi.fn(async () => "0xsig" as Hex);
    const driver = createPeerBuyerDriver({
      wallet: {
        account: { address: caller },
        signMessage,
        getChainId: async () => chainId,
        getAddresses: async () => [caller],
      } as unknown as WalletClient,
      publicClient: { chain: { id: 8453 }, getCode: async () => code } as unknown as PublicClient,
    });
    return { driver, signMessage };
  }
  it.each([
    ["the wrong chain", 1, undefined, "session_conflict"],
    ["a contract wallet", 8453, "0x6080604052" as Hex, "peer_contract_wallet"],
  ])("asks no enrollment signature on %s", async (_name, chainId, code, reason) => {
    vi.spyOn(peerSdk, "apiRequestIdentityAttestation").mockResolvedValue({
      success: true,
      responseObject: {
        platform: "revolut",
        actionType: "register_revolut",
        typedDataValue: { callerAddress: caller },
      },
    } as never);
    const enroll = vi.spyOn(walletAuth, "peerEnrollIdentity").mockResolvedValue();
    const { driver, signMessage } = driverOn(chainId, code);
    await expect(
      driver.enroll!("revolut", { encryptedSessionMaterial: "sealed", params: {} }),
    ).rejects.toThrow(reason);
    expect(enroll).not.toHaveBeenCalled();
    expect(signMessage).not.toHaveBeenCalled();
  });
});
