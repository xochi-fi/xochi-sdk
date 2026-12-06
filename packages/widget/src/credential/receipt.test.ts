// @vitest-environment jsdom
import { ORACLE_ABI } from "@xochi/sdk/abis";
import {
  concatHex,
  encodeFunctionData,
  getAddress,
  keccak256,
  numberToHex,
  padHex,
  type Hex,
} from "viem";
import { afterEach, describe, expect, it } from "vitest";

import {
  decodeReceiptTx,
  loadReceiptTx,
  receiptStorageKey,
  saveReceiptTx,
  type ReceiptKey,
} from "./receipt.js";

const ORACLE: Hex = "0xC07a5D2b0c1E3c1dA3f6b8e1D1E2a4B5c6d78386";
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
      proofType: 4,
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

describe("decodeReceiptTx (0x09)", () => {
  const hash = (seed: number): Hex => `0x${seed.toString(16).padStart(2, "0").repeat(32)}`;
  const providers = [1, 2, 3].map((id) => ({
    id,
    publisher: ORACLE,
    credentialSigner: ORACLE,
    signerPubkeyHash: hash(id),
  }));
  const multiKey: ReceiptKey = { ...key, jurisdictionId: 1, proofType: 9 };
  /** 0x09 public inputs: jurisdiction, set, config, time, meets, M, five signer hashes, chain, oracle, submitter. */
  const multiInputs = (signers: Hex[], thresholdM = 2): Hex =>
    concatHex([
      word(1),
      hash(0xaa),
      hash(0xbb),
      word(1_765_000_000),
      word(1),
      word(thresholdM),
      ...[0, 1, 2, 3, 4].map((slot) => signers[slot] ?? word(0)),
      word(84532),
      padHex(ORACLE, { size: 32 }),
      padHex(HOLDER, { size: 32 }),
    ]);
  const decodeMulti = (inputs: Hex, proofType = 9) =>
    decodeReceiptTx({
      key: multiKey,
      publicInputsHash: keccak256(inputs),
      tx: {
        hash: TX,
        from: HOLDER,
        to: ORACLE,
        input: call({ jurisdictionId: 1, proofType, inputs }),
      },
      succeeded: true,
      providers,
    });

  it("names the signing providers and M from the active slots", () => {
    expect(decodeMulti(multiInputs([hash(1), word(0), hash(2)]))).toEqual({
      proofType: 9,
      txHash: TX,
      signers: [1n, 2n],
      thresholdM: 2,
    });
  });

  it("refuses a signer the deployment does not register", () => {
    expect(decodeMulti(multiInputs([hash(1), hash(9)]))).toBeNull();
  });

  it("refuses a 0x04 call under a 0x09 key, and a 0x09 layout of the wrong length", () => {
    expect(decodeMulti(multiInputs([hash(1), hash(2)]), 4)).toBeNull();
    const short = concatHex([word(1), word(1)]);
    expect(decodeMulti(short)).toBeNull();
  });

  it("keeps the 0x09 tx apart from the 0x04 one", () => {
    expect(receiptStorageKey(multiKey)).toBe(
      `xochi:credential-receipt:84532:${getAddress(ORACLE)}:1:9:${HOLDER}`,
    );
    expect(receiptStorageKey({ ...multiKey, proofType: 4 })).toBe(
      `xochi:credential-receipt:84532:${getAddress(ORACLE)}:1:${HOLDER}`,
    );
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
