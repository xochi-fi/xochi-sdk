import { describe, it, expect } from "vitest";
import { pad, zeroAddress, zeroHash, type Hex } from "viem";
import { approvalFixture } from "../../test/approvalFixture.js";
const owner = "0x2222222222222222222222222222222222222222",
  hash = pad("0xcd");
const setup = () => approvalFixture(owner, hash);
function check(f: ReturnType<typeof setup>) {
  return f.reads.reconcile(hash, "approve_usdc", owner, f.plan, undefined, f.attempt);
}
describe("Base approval evidence", () => {
  it("confirms one successful operation with a separate smaller transfer", async () => {
    const f = setup();
    expect(await check(f)).toEqual({ state: "confirmed", wrappedApproval: true });
    expect(await f.reads.reconcile(hash, "approve_usdc", owner, f.plan)).toEqual({
      state: "pending",
    });
    for (const action of ["create_deposit", "withdraw_unmatched"] as const)
      expect(await f.reads.reconcile(hash, action, owner, f.plan, undefined, f.attempt)).toEqual({
        state: "pending",
      });
  });
  it("recognizes a single execute with no fee or paymaster", async () => {
    const f = approvalFixture(owner, hash, Date.now(), { single: true, paymaster: zeroAddress });
    expect(await check(f)).toEqual({ state: "confirmed", wrappedApproval: true });
  });
  it("refuses an internally consistent operation with different wallet calls", async () => {
    const different = approvalFixture(owner, hash, Date.now(), { approvalData: "0x1234" });
    expect(await check(different)).toEqual({ state: "pending" });
    const fee = approvalFixture(owner, hash, Date.now(), { fee: 2001n });
    fee.transfer.data = setup().transfer.data;
    expect(await check(fee)).toEqual({ state: "pending" });
  });
  it("rejects a matching unrelated transfer or an unrecognized paymaster", async () => {
    const other = "0x3333333333333333333333333333333333333333";
    expect(await check(approvalFixture(owner, hash, Date.now(), { collector: other }))).toEqual({
      state: "pending",
    });
    for (const paymaster of [other, zeroAddress] as const)
      expect(await check(approvalFixture(owner, hash, Date.now(), { paymaster }))).toEqual({
        state: "pending",
      });
  });
  it("still requires the exact direct transaction", async () => {
    const f = setup();
    Object.assign(f.tx, { from: owner, to: f.plan.to, input: f.plan.data });
    Object.assign(f.receipt, { from: owner, to: f.plan.to, logs: [] });
    expect(await check(f)).toEqual({ state: "confirmed" });
    f.tx.input = "0x1234";
    expect(await check(f)).toEqual({ state: "pending" });
  });
  const failures: Record<string, (f: ReturnType<typeof setup>) => unknown> = {
    "a different receipt target": (f) => (f.receipt.to = zeroAddress),
    "nonzero outer value": (f) => (f.tx.value = 1n),
    "nonzero approval value": (f) => (f.plan.value = 1n),
    "different plan token": (f) => (f.plan.to = zeroAddress),
    "different receipt sender": (f) => (f.receipt.from = zeroAddress),
    "different transaction index": (f) => f.receipt.transactionIndex++,
    "missing matching fee event": (f) => f.receipt.logs.splice(2, 1),
    "log from another block": (f) => f.approval.blockNumber++,
    "extra approval topic": (f) => f.approval.topics.push(zeroHash),
    "paymaster mismatch": (f) => (f.event.topics[3] = zeroHash),
    "future timestamp": (f) => (f.block.timestamp += 60n),
    "late inclusion": (f) => (f.attempt.claimedAt -= 1801000),
    "wrong RPC chain": (f) => (f.state.chain = 1),
    "wrong transaction chain": (f) => (f.tx.chainId = 1),
    "wrong plan chain": (f) => (f.plan.chainId = 1),
    "wrong account": (f) => (f.tx.input = f.input([{ ...f.op, sender: zeroAddress }])),
    "wrong operation": (f) => (f.tx.input = f.input([{ ...f.op, nonce: 18n }])),
    "wrong transaction": (f) => (f.tx.hash = zeroHash),
    "wrong receipt": (f) => (f.receipt.transactionHash = zeroHash),
    "wrong target": (f) => (f.tx.to = zeroAddress),
    "wrong block": (f) => (f.block.hash = zeroHash),
    "prior transaction": (f) => f.block.timestamp--,
    "wrong amount": (f) => (f.attempt.amount = "100"),
    "wrong token": (f) => (f.approval.address = zeroAddress),
    "wrong owner": (f) => (f.approval.topics[1] = zeroHash),
    "wrong spender": (f) => (f.approval.topics[2] = zeroHash),
    "wrong value": (f) => (f.approval.data = zeroHash),
    "wrong calldata": (f) => (f.plan.data = "0x1234"),
    "missing approval": (f) => f.receipt.logs.splice(1, 1),
    "missing boundary": (f) => f.receipt.logs.shift(),
    "validation approval": (f) => {
      f.before.logIndex = 6;
      f.approval.logIndex = 5;
      f.receipt.logs = [f.approval, f.before, f.transfer, f.event];
    },
    "duplicate approval": (f) => f.receipt.logs.push({ ...f.approval, logIndex: 9 }),
    "another operation": (f) => (f.tx.input = f.input([f.op, f.op])),
    "another event": (f) => f.receipt.logs.push({ ...f.event, logIndex: 9 }),
    "failed operation": (f) => (f.event.data = f.event.data.replace(/1(?=.{128}$)/, "0") as Hex),
    "other sender": (f) => (f.event.topics[2] = zeroHash),
    "other hash": (f) => (f.event.topics[1] = zeroHash),
    "removed log": (f) => (f.approval.removed = true),
    "wrong log transaction": (f) => (f.event.transactionHash = zeroHash),
    "failed outer": (f) => (f.receipt.status = "reverted"),
    "full transfer": (f) => (f.transfer.data = f.approval.data),
    "spent allowance": (f) => f.state.allowance--,
    "unavailable RPC": (f) =>
      (f.client.getTransaction = async () => {
        throw Error();
      }),
  };
  it.each(Object.keys(failures))("leaves %s pending", async (name) => {
    const f = setup();
    failures[name]!(f);
    expect(await check(f)).toEqual({ state: "pending" });
  });
});
