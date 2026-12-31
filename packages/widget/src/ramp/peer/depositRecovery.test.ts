import { describe, it, expect } from "vitest";
import { getSpreadOracleConfig } from "@zkp2p/sdk";
import { encodePacked, pad, zeroAddress, zeroHash, type Hex } from "viem";
import { depositFixture } from "../../test/depositFixture.js";
import { createDefaultMakerReads } from "./liveReads.js";
import { createLiveMakerSDK } from "../offramp/port.js";
const owner = "0x2222222222222222222222222222222222222222",
  hash = pad("0xcc");
const setup = () => {
  const f = depositFixture(owner, hash);
  const attempt = { ...f.attempt, rail: "wise", currency: "USD", payeeHash: f.payee as string };
  const saved = {
    operationRef: "synthetic",
    creationTxHash: hash,
    legRevision: "4",
    escrowAddress: f.escrow,
    depositId: null,
  };
  return { ...f, attempt, saved };
};
type Fixture = ReturnType<typeof setup>;
function check(f: Fixture) {
  return f.reads.reconcile(hash, "create_deposit", owner, f.plan, undefined, undefined, f.attempt);
}
describe("wrapped Peer creation", () => {
  it("uses the exact pinned SDK bytes with attribution and needs no remaining allowance", async () => {
    const f = setup();
    const sdk = createLiveMakerSDK(
      owner,
      {
        request: async () => {
          throw Error("unexpected request");
        },
      },
      "production",
    );
    const { prepared } = await sdk.prepareCreateDeposit({
      token: f.movement.address,
      escrowAddress: f.escrow,
      amount: 25000000n,
      intentAmountRange: { min: 1000000n, max: 25000000n },
      processorNames: ["wise"],
      payeeDetailsHashes: [f.payee],
      conversionRates: [[{ currency: "USD", conversionRate: "1000000000000000000" }]],
      retainOnEmpty: true,
    });
    expect(prepared.data).toBe(f.plan.data);
    f.state.allowance = 0n;
    expect(await check(f)).toMatchObject({
      state: "confirmed",
      depositId: "123",
      amount: "25000000",
      currency: "USD",
    });
    expect(
      await f.reads.reconcile(
        hash,
        "withdraw_unmatched",
        owner,
        f.plan,
        undefined,
        undefined,
        f.attempt,
      ),
    ).toEqual({ state: "pending" });
    expect(await f.reads.reconcile(hash, "create_deposit", owner, f.plan)).toEqual({
      state: "pending",
    });
  });
  it.each(["EUR", "GBP"] as const)("requires the matching %s oracle event", async (currency) => {
    const f = depositFixture(owner, hash, Date.now(), undefined, currency);
    const read = () =>
      f.reads.reconcile(hash, "create_deposit", owner, f.plan, undefined, undefined, {
        ...f.attempt,
        rail: "wise",
        currency,
        payeeHash: f.payee,
      });
    expect(await read()).toMatchObject({ state: "confirmed", currency });
    const observe = () =>
      f.rebuild(setup().saved, undefined, undefined, { ...f.attempt, rail: "wise", currency });
    expect(await observe()).toEqual({ state: "escrow_observed" });
    f.receipt.logs.splice(4, 1);
    expect(await observe()).toEqual({ state: "pending" });
    expect(await read()).toEqual({ state: "pending" });
  });
  const eur = getSpreadOracleConfig("EUR")!,
    gbp = getSpreadOracleConfig("GBP")!;
  const packed = (feed = eur.feed, decimals = eur.decimals, invert = eur.invert) =>
    encodePacked(["address", "uint8", "bool"], [feed, decimals, invert]);
  it.each([
    ["other feed", { event: packed(gbp.feed) }],
    ["wrong decimals", { event: packed(eur.feed, eur.decimals + 1) }],
    ["wrong inversion", { event: packed(eur.feed, eur.decimals, !eur.invert) }],
    ["wrong adapter", { adapter: zeroAddress }],
    ["wrong spread", { spread: 1 }],
    ["wrong staleness", { staleness: eur.maxStaleness + 1 }],
    ["padded event", { event: eur.adapterConfig }],
    ["packed call", { call: packed() }],
    ["other call", { call: gbp.adapterConfig }],
    ["matching but unrelated call and event", { call: gbp.adapterConfig, event: packed(gbp.feed) }],
  ] as const)("rejects EUR %s on both paths", async (_, variant) => {
    const f = depositFixture(owner, hash, Date.now(), undefined, "EUR", variant);
    const attempt = { ...f.attempt, rail: "wise", currency: "EUR" };
    expect(
      await f.reads.reconcile(hash, "create_deposit", owner, f.plan, undefined, undefined, {
        ...attempt,
        payeeHash: f.payee,
      }),
    ).toEqual({ state: "pending" });
    expect(await f.rebuild(setup().saved, undefined, undefined, attempt)).toEqual({
      state: "pending",
    });
  });
  it("checks an older saved order against original inclusion, mapping and row", async () => {
    const f = setup();
    const { rebuild } = createDefaultMakerReads({
      publicClient: f.client,
      wallet: owner,
      registered: () => undefined,
      now: () => Date.now() + 86400000,
    });
    const row = { ...f.attempt, payeeHash: undefined };
    expect(await rebuild(f.saved, undefined, undefined, row)).toEqual({ state: "escrow_observed" });
    expect(
      await rebuild({ ...f.saved, depositId: "123" }, undefined, undefined, row),
    ).toMatchObject({ state: "confirmed", depositId: "123" });
    expect(await rebuild(f.saved)).toEqual({ state: "pending" });
    for (const patch of [
      { creationTxHash: null },
      { depositId: "456" },
      { escrowAddress: zeroAddress },
      { depositId: "123", legRevision: "5" },
    ])
      expect(await rebuild({ ...f.saved, ...patch }, undefined, undefined, row)).toEqual({
        state: "pending",
      });
    for (const patch of [
      { rail: "revolut" },
      { currency: "EUR" },
      { amount: "25000001" },
      { claimedAt: row.claimedAt - 2000000 },
    ])
      expect(await rebuild(f.saved, undefined, undefined, { ...row, ...patch })).toEqual({
        state: "pending",
      });
  });
  it("rejects a matching unrelated second transfer", async () => {
    const f = depositFixture(owner, hash, Date.now(), "0x3333333333333333333333333333333333333333");
    expect(
      await f.reads.reconcile(hash, "create_deposit", owner, f.plan, undefined, undefined, {
        ...f.attempt,
        rail: "wise",
        currency: "USD",
        payeeHash: f.payee,
      }),
    ).toEqual({ state: "pending" });
  });
  const failures: Record<string, (f: Fixture) => unknown> = {
    "different handoff": (f) => (f.plan.data = "0xdead"),
    "different payee": (f) => (f.attempt.payeeHash = zeroHash),
    "different rail": (f) => (f.attempt.rail = "revolut"),
    "different currency": (f) => (f.attempt.currency = "EUR"),
    "different amount": (f) => (f.attempt.amount = "10000000"),
    "different target": (f) => (f.plan.to = zeroAddress),
    "wrong RPC": (f) => (f.state.chain = 1),
    "other receipt": (f) => (f.receipt.transactionHash = zeroHash),
    "wrong chain": (f) => (f.tx.chainId = 1),
    "failed outer": (f) => (f.receipt.status = "reverted"),
    "failed operation": (f) => (f.event.data = f.event.data.replace(/1(?=.{128}$)/, "0") as Hex),
    "wrong operation": (f) => (f.event.topics[1] = zeroHash),
    "mixed bundle": (f) => (f.tx.input = f.input([f.op, { ...f.op, sender: zeroAddress }])),
    "untrusted destination": (f) => (f.receipt.to = f.tx.to = zeroAddress),
    "removed creation": (f) => (f.received.removed = true),
    "other event id": (f) => (f.listed.topics[1] = zeroHash),
    "wrong escrow": (f) => (f.received.address = zeroAddress),
    "another owner": (f) => (f.received.topics[2] = zeroHash),
    "another token": (f) => (f.received.topics[3] = zeroHash),
    "incorrect range": (f) => (f.received.data = zeroHash),
    "another gate": (f) => (f.added.data = zeroHash),
    "another payee": (f) => (f.added.topics[3] = zeroHash),
    "another method": (f) => (f.added.topics[2] = zeroHash),
    "another rate": (f) => (f.listed.data = zeroHash),
    "other fiat": (f) => (f.listed.topics[3] = zeroHash),
    "missing creation": (f) => f.receipt.logs.splice(1, 1),
    "missing movement": (f) => f.receipt.logs.splice(4, 1),
    "incorrect movement": (f) => (f.movement.data = f.transfer.data),
    "wrong recipient": (f) => (f.movement.topics[2] = zeroHash),
    "wrong fee": (f) => (f.transfer.data = f.movement.data),
    "ambiguous creation": (f) => {
      f.receipt.logs.splice(2, 0, { ...f.received });
      f.receipt.logs.forEach((l, i) => (l.logIndex = i));
    },
    "validation event": (f) => {
      f.receipt.logs.splice(0, 2, f.received, f.before);
      f.receipt.logs.forEach((l, i) => (l.logIndex = i));
    },
    "another block": (f) => (f.block.hash = zeroHash),
    "transaction replaced": (f) => (f.block.transactions[1] = zeroHash),
    "older transaction": (f) => f.block.timestamp--,
    "RPC unavailable": (f) =>
      (f.client.getBlock = async () => {
        throw Error();
      }),
  };
  it.each(Object.keys(failures))("keeps %s pending", async (key) => {
    const f = setup();
    failures[key](f);
    expect(await check(f)).toEqual({ state: "pending" });
  });
});
