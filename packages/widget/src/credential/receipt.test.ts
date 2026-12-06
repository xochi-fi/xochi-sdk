// @vitest-environment jsdom
import { ORACLE_ABI } from "@xochi/sdk/abis";
import { concatHex, encodeFunctionData, keccak256, numberToHex, padHex, type Hex } from "viem";
import { afterEach, describe, expect, it } from "vitest";

import {
  decodeReceiptTx,
  loadReceiptTx,
  receiptStorageKey,
  saveReceiptTx,
  type ReceiptKey,
} from "./receipt.js";

const ORACLE = "0xC07a5D2b0c1E3c1dA3f6b8e1D1E2a4B5c6d78386";
const HOLDER = "0x14dC79964da2C08b23698B3D3cc7Ca32193d9955";
const ROOT = `0x0c11${"0".repeat(56)}671e` as const;
const TX = `0x6055${"0".repeat(56)}22f5` as const;

const key: ReceiptKey = { chainId: 84532, oracle: ORACLE, jurisdictionId: 0, holder: HOLDER };

const word = (value: bigint | number): Hex => padHex(numberToHex(value), { size: 32 });

/** 0x04 public inputs: provider_id, credential_type, is_valid, credential_root, current_timestamp, submitter. */
const publicInputs = concatHex([
  word(1),
  word(1),
  word(1),
  ROOT,
  word(1_765_000_000),
  padHex(HOLDER, { size: 32 }),
]);

const call = (change: { jurisdictionId?: number; proofType?: number; inputs?: Hex } = {}) =>
  encodeFunctionData({
    abi: ORACLE_ABI,
    functionName: "submitCompliance",
    args: [
      change.jurisdictionId ?? 0,
      change.proofType ?? 4,
      "0x1234",
      change.inputs ?? publicInputs,
      `0x${"00".repeat(32)}`,
    ],
  });

const decode = (
  change: {
    input?: Hex;
    from?: string;
    to?: string | null;
    succeeded?: boolean;
    hash?: Hex;
  } = {},
) =>
  decodeReceiptTx({
    key,
    publicInputsHash: change.hash ?? keccak256(publicInputs),
    tx: {
      hash: TX,
      from: (change.from ?? HOLDER) as Hex,
      to: (change.to === undefined ? ORACLE : change.to) as Hex | null,
      input: change.input ?? call(),
    },
    succeeded: change.succeeded ?? true,
  });

describe("decodeReceiptTx", () => {
  it("reads provider, type and root from the holder's 0x04 call", () => {
    expect(decode()).toEqual({
      txHash: TX,
      providerId: 1n,
      credentialType: 1,
      credentialRoot: ROOT,
    });
  });

  it("matches addresses in any case", () => {
    expect(decode({ from: HOLDER.toLowerCase(), to: ORACLE.toLowerCase() })).not.toBeNull();
  });

  it.each([
    ["a reverted tx", { succeeded: false }],
    ["a contract creation", { to: null }],
    ["another contract", { to: HOLDER }],
    ["another sender", { from: ORACLE }],
    ["a stale tx (the attestation was renewed since)", { hash: keccak256("0x01") }],
    ["another jurisdiction", { input: call({ jurisdictionId: 1 }) }],
    ["another proof type", { input: call({ proofType: 7 }) }],
    ["calldata that is not an Oracle call", { input: "0xdeadbeef" as Hex }],
  ])("refuses %s", (_, change) => {
    expect(decode(change)).toBeNull();
  });

  it("refuses public inputs of the wrong length even when the hash matches", () => {
    const short = concatHex([word(1), word(1)]);
    expect(decode({ input: call({ inputs: short }), hash: keccak256(short) })).toBeNull();
  });
});

describe("receipt tx storage", () => {
  afterEach(() => localStorage.clear());

  it("keeps one hash per chain, Oracle, jurisdiction and holder", () => {
    saveReceiptTx(key, TX);
    expect(loadReceiptTx(key)).toBe(TX);
    expect(loadReceiptTx({ ...key, jurisdictionId: 1 })).toBeNull();
    expect(loadReceiptTx({ ...key, chainId: 11155111 })).toBeNull();
    expect(receiptStorageKey({ ...key, holder: HOLDER.toLowerCase() as Hex })).toBe(
      receiptStorageKey(key),
    );
  });

  it("drops another wallet's kept tx when this one saves, so none are linked", () => {
    const other = { ...key, holder: ORACLE as Hex };
    saveReceiptTx(other, TX);
    localStorage.setItem("unrelated", "kept");
    saveReceiptTx(key, TX);
    expect(loadReceiptTx(other)).toBeNull();
    expect(loadReceiptTx(key)).toBe(TX);
    expect(localStorage.getItem("unrelated")).toBe("kept");
  });

  it("ignores a stored value that is not a tx hash", () => {
    localStorage.setItem(receiptStorageKey(key), "not a hash");
    expect(loadReceiptTx(key)).toBeNull();
  });
});
