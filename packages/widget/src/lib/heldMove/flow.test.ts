import { describe, expect, it, vi } from "vitest";
import {
  decodeFunctionData,
  encodeFunctionData,
  erc20Abi,
  getAddress,
  recoverAddress,
  keccak256,
  parseAbi,
  stringToBytes,
  type Address,
  type Hex,
} from "viem";
import { privateKeyToAddress } from "viem/accounts";
import {
  computeEip7702AuthorizationHash,
  computeMetaAddressFromKeys,
  deriveStealthKeys,
  deriveStealthScheme1Keys,
  encodeMetaAddress,
  ERC5564_NATIVE_TOKEN,
} from "@xochi/signer";
import {
  HELD_MOVE_7702_DELEGATES,
  SIMPLE_7702_ACCOUNT,
  TRUSTED_ERC20_PAYMASTERS,
} from "@xochi/client";
import { parseStealthMetaAddress } from "../../pages/send/stealthRecipient.js";
import { heldMoveStub, type StubOptions } from "../../test/heldMoveStub.js";
import { privateDestination, type HeldPayment } from "../restealth.js";
import { createHeldMoveClient } from "./client.js";
import { quoteHeld, sendHeld, type HeldDeps } from "./flow.js";
import { heldPrivateKey } from "./keys.js";
import { newOneTimeAddress, oneTimeHolds } from "./oneTime.js";
import { heldMoveChallenge } from "./proof.js";

const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const SOURCE = "0x2222222222222222222222222222222222222222";
const FRIEND: Address = "0x52c1a7d000000000000000000000000061d29a0e";
const keys = deriveStealthKeys(`0x${"1b".repeat(65)}`);
const passkey = deriveStealthScheme1Keys(new Uint8Array(32).fill(7));
const recipientKeys = deriveStealthScheme1Keys(new Uint8Array(32).fill(9));
const recipient = (() => {
  const parsed = parseStealthMetaAddress(
    encodeMetaAddress(computeMetaAddressFromKeys(recipientKeys, 1)),
  );
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.recipient;
})();

const row = (owner = keys, token = USDC, amount = 1_000_000n): HeldPayment => ({
  chainId: 8453,
  address: privateDestination(owner, SOURCE).toLowerCase(),
  source: SOURCE,
  token,
  amount,
});

function setup(options: Partial<StubOptions> = {}, held = row()) {
  const stub = heldMoveStub({ balance: held.amount, ...options });
  const deps: HeldDeps = {
    client: createHeldMoveClient(stub.post),
    balance: async () => held.amount,
    blockNumber: async () => 50n,
    trustedDelegates: (chainId) => HELD_MOVE_7702_DELEGATES[chainId] ?? [],
    paymasters: (chainId) => TRUSTED_ERC20_PAYMASTERS[chainId] ?? [],
    now: () => 1_766_000_000_000,
    sleep: vi.fn(async () => undefined),
  };
  return { stub, deps, held };
}

describe("held move", () => {
  it("quotes a self-pay move on Base Sepolia (84532) under its pins, for the staging rehearsal", async () => {
    // Pimlico quotes Base Sepolia USDC through 0x8888...2402 (pimlico_getTokenQuotes, 2026-12-24).
    const sepolia = {
      ...row(),
      chainId: 84532,
      token: "0x036cbd53842c5426634e7929541ec2318f3dcf7e",
    };
    const { deps } = setup({ mode: "self_pay" }, sepolia);
    const quoted = await quoteHeld({ row: sepolia, destination: FRIEND }, keys, deps);
    if (!quoted.ok) throw new Error("refused");
    expect(quoted.quote.prepared).toMatchObject({ chainId: 84532, mode: "self_pay" });
    // Without the 84532 paymaster pin the same quote is refused.
    const unpinned = await quoteHeld({ row: sepolia, destination: FRIEND }, keys, {
      ...deps,
      paymasters: () => [],
    });
    expect(unpinned.ok).toBe(false);
  });

  it("prepares with a proof P'' signed, then signs the verified op and its authorization", async () => {
    const { stub, deps, held } = setup();
    const quoted = await quoteHeld({ row: held, destination: FRIEND }, keys, deps);
    if (!quoted.ok) throw new Error("refused");
    expect(quoted.quote.prepared.mode).toBe("self_pay");
    expect(quoted.quote.prepared.amountOut).toBe(990_000n);
    expect(quoted.quote.prepared.feeCap).toBe(10_000n);
    const [request] = stub.requests.prepare;
    expect(request).toMatchObject({
      chainId: 8453,
      heldAddress: held.address,
      token: USDC,
      destination: FRIEND.toLowerCase(),
      sourceAddress: SOURCE,
      proofIssuedAt: 1_766_000_000,
    });
    expect(request!.announcement).toBeUndefined();
    const challenge = heldMoveChallenge({
      chainId: 8453,
      heldAddress: held.address,
      token: USDC,
      destination: FRIEND,
      issuedAt: 1_766_000_000,
    });
    expect(challenge).toBe(
      `xochi-held-move-v1:8453:${held.address}:${USDC}:${FRIEND.toLowerCase()}:1766000000`,
    );
    expect(
      await recoverAddress({
        hash: keccak256(stringToBytes(challenge)),
        signature: request!.ownershipProof as Hex,
      }),
    ).toBe(getAddress(held.address));

    expect(await sendHeld(quoted.quote, keys, deps)).toEqual({
      status: "landed",
      txHash: `0x${"ab".repeat(32)}`,
    });
    const [submit] = stub.requests.submit;
    expect(
      await recoverAddress({
        hash: quoted.quote.prepared.userOpHash as Hex,
        signature: submit!.signature as Hex,
      }),
    ).toBe(getAddress(held.address));
    expect(
      await recoverAddress({
        hash: computeEip7702AuthorizationHash({
          chainId: 8453,
          address: SIMPLE_7702_ACCOUNT,
          nonce: 0,
        }) as Hex,
        signature: submit!.authorizationSignature as Hex,
      }),
    ).toBe(getAddress(held.address));
  });

  it("sends no authorization after the first op", async () => {
    const { stub, deps, held } = setup({ firstOp: false });
    const quoted = await quoteHeld({ row: held, destination: FRIEND }, keys, deps);
    if (!quoted.ok) throw new Error("refused");
    await sendHeld(quoted.quote, keys, deps);
    expect(stub.requests.submit[0]!.authorizationSignature).toBeUndefined();
  });

  it.each(["sponsored", "native"] as const)("verifies a %s move", async (mode) => {
    const held = row(keys, mode === "native" ? ERC5564_NATIVE_TOKEN : USDC);
    const { stub, deps } = setup({ mode }, held);
    const quoted = await quoteHeld({ row: held, destination: FRIEND }, keys, deps);
    expect(quoted.ok).toBe(true);
    expect(stub.requests.prepare[0]!.token).toBe(mode === "native" ? "native" : USDC);
  });

  it("pays a recipient's one-time address and announces it, then wipes the ephemeral key", async () => {
    const { stub, deps, held } = setup();
    const oneTime = newOneTimeAddress(recipient);
    const quoted = await quoteHeld(
      { row: held, destination: oneTime.address, oneTime: { recipient, address: oneTime } },
      keys,
      deps,
    );
    if (!quoted.ok) throw new Error("refused");
    expect(stub.requests.prepare[0]!.announcement).toEqual({
      schemeId: 1,
      ephemeralPubKey: oneTime.ephemeralPubKey,
      viewTag: oneTime.viewTag,
    });
    expect(stub.requests.prepare[0]!.destination).toBe(oneTime.address.toLowerCase());
    expect((await sendHeld(quoted.quote, keys, deps)).status).toBe("landed");
    expect(oneTime.ephemeralPrivKey.every((byte) => byte === 0)).toBe(true);
  });

  it("derives a new address each time", () => {
    const first = newOneTimeAddress(recipient);
    const second = newOneTimeAddress(recipient);
    expect(first.address).not.toBe(second.address);
    expect(oneTimeHolds(recipient, first)).toBe(true);
    expect(oneTimeHolds(recipient, { ...first, viewTag: (first.viewTag + 1) % 256 })).toBe(false);
  });

  const tamper: Array<[string, StubOptions["serve"], boolean?]> = [
    [
      "another destination",
      (body) => rewriteTransfer(body, "0x9999999999999999999999999999999999999999"),
    ],
    [
      "an unpinned paymaster",
      (body) => ({
        ...body,
        userOperation: {
          ...(body.userOperation as object),
          paymaster: "0x1111111111111111111111111111111111111111",
        },
      }),
    ],
    [
      "an untrusted delegate",
      (body) => ({
        ...body,
        userOperation: {
          ...(body.userOperation as object),
          eip7702Auth: {
            address: "0x1111111111111111111111111111111111111111",
            chainId: 8453,
            nonce: "0x0",
          },
        },
      }),
    ],
    ["a wrong hash", (body) => ({ ...body, userOpHash: `0x${"00".repeat(32)}` })],
    ["a fee that does not add up", (body) => ({ ...body, feeCap: "20000" })],
    ["another chain", (body) => ({ ...body, chainId: 1 })],
    ["a missing announce", (body) => dropLastCall(body), true],
  ];

  it.each(tamper)("refuses an op with %s", async (_name, serve, announce) => {
    const { deps, held, stub } = setup({ serve });
    const oneTime = newOneTimeAddress(recipient);
    const quoted = await quoteHeld(
      announce
        ? { row: held, destination: oneTime.address, oneTime: { recipient, address: oneTime } }
        : { row: held, destination: FRIEND },
      keys,
      deps,
    );
    expect(quoted).toEqual({ ok: false, refusal: null, offline: false });
    expect(stub.requests.submit).toEqual([]);
  });

  it("refuses a one-time address its keys no longer give", async () => {
    const { deps, held, stub } = setup();
    const oneTime = newOneTimeAddress(recipient);
    const forged = { ...oneTime, viewTag: (oneTime.viewTag + 1) % 256 };
    const quoted = await quoteHeld(
      { row: held, destination: oneTime.address, oneTime: { recipient, address: forged } },
      keys,
      deps,
    );
    expect(quoted.ok).toBe(false);
    expect(stub.requests.prepare).toEqual([]);
  });

  it("passes Riddler's refusal and retryAfter through", async () => {
    const { deps, held } = setup({ refuse: { code: "daily_budget_exhausted", retryAfter: 3_600 } });
    expect(await quoteHeld({ row: held, destination: FRIEND }, keys, deps)).toEqual({
      ok: false,
      refusal: "daily_budget_exhausted",
      retryAfter: 3_600,
    });
  });

  it.each([
    [
      "the Xochi API's",
      { success: false, error: "x", error_category: "fee_too_high", retryAfter: 9 },
    ],
    ["the earlier", { error: { code: "fee_too_high", retryAfter: 9 } }],
    [
      "Riddler's",
      { error: { code: "validation_failed", details: { reason: "fee_too_high", retryAfter: 9 } } },
    ],
    [
      "a top-level details",
      {
        error: "x",
        error_category: "validation_failed",
        details: { reason: "fee_too_high" },
        retryAfter: 9,
      },
    ],
  ])("reads %s refusal shape", async (_name, body) => {
    const client = createHeldMoveClient(async () => ({ status: 422, body }));
    expect(await client.submit({ chainId: 8453, userOpHash: "0x", signature: "0x" })).toEqual({
      ok: false,
      refusal: "fee_too_high",
      retryAfter: 9,
      status: 422,
    });
  });

  it("reads Riddler's validation_failed code", async () => {
    const client = createHeldMoveClient(async () => ({
      status: 422,
      body: { success: false, error: "x", error_category: "validation_failed" },
    }));
    expect(await client.submit({ chainId: 8453, userOpHash: "0x", signature: "0x" })).toEqual({
      ok: false,
      refusal: "validation_failed",
      status: 422,
    });
  });

  it("keeps a top-level retryAfter on an unknown code", async () => {
    const client = createHeldMoveClient(async () => ({
      status: 503,
      body: { success: false, error: "x", error_category: "something_new", retryAfter: 4 },
    }));
    expect(await client.submit({ chainId: 8453, userOpHash: "0x", signature: "0x" })).toEqual({
      ok: false,
      refusal: null,
      offline: false,
      status: 503,
      retryAfter: 4,
    });
  });

  it("parses a pending submit that omits txHash and feeCharged", async () => {
    const { deps, held } = setup({
      serveSubmit: (n) => (n === 0 ? { status: 200, body: { status: "pending" } } : undefined),
    });
    const quoted = await quoteHeld({ row: held, destination: FRIEND }, keys, deps);
    if (!quoted.ok) throw new Error("refused");
    expect(await sendHeld(quoted.quote, keys, deps)).toMatchObject({ status: "landed" });
    expect(deps.sleep).toHaveBeenCalledTimes(1);
  });

  it("says offline when the request never left", async () => {
    const { deps, held } = setup({ offline: true });
    expect(await quoteHeld({ row: held, destination: FRIEND }, keys, deps)).toEqual({
      ok: false,
      refusal: null,
      offline: true,
    });
  });

  const refuse = (status: number, code: string, retryAfter?: number) => ({
    status,
    body: {
      success: false,
      error: "refused",
      error_category: code,
      ...(retryAfter !== undefined && { retryAfter }),
    },
  });
  it.each([
    ["offline", { offline: "submit" as const }, "offline", 0],
    ["a 500", { serveSubmit: () => ({ status: 500, body: "oops" }) }, "pending", 1],
    ["a 500 internal_error", { serveSubmit: () => refuse(500, "internal_error") }, "failed", 1],
    [
      "only 503 temporarily_unavailable",
      { serveSubmit: () => refuse(503, "temporarily_unavailable") },
      "failed",
      20,
    ],
    ["only plain 503s", { serveSubmit: () => ({ status: 503, body: null }) }, "pending", 20],
    [
      "only 503 claim_service_unavailable",
      { serveSubmit: () => refuse(503, "claim_service_unavailable") },
      "pending",
      20,
    ],
    ["only 429s", { serveSubmit: () => refuse(429, "rate_limited") }, "pending", 20],
    ["a 422", { serveSubmit: () => refuse(422, "bundler_refused") }, "failed", 1],
    [
      "a 422 with an unknown code",
      { serveSubmit: () => refuse(422, "something_new") },
      "failed",
      1,
    ],
    ["the multi-claim 400", { serveSubmit: () => refuse(400, "multi_claim") }, "failed", 1],
    ["a first 410", { serveSubmit: () => refuse(410, "prepare_expired") }, "failed", 1],
    ["a first 401", { serveSubmit: () => ({ status: 401, body: null }) }, "failed", 1],
    [
      "a 503 then landed",
      { serveSubmit: (n: number) => (n === 0 ? refuse(503, "rate_limited", 3) : undefined) },
      "landed",
      2,
    ],
  ])("treats a submit answered with %s as %s", async (_name, options, status, submits) => {
    const { stub, deps, held } = setup(options);
    const quoted = await quoteHeld({ row: held, destination: FRIEND }, keys, deps);
    if (!quoted.ok) throw new Error("refused");
    expect(await sendHeld(quoted.quote, keys, deps)).toMatchObject({ status });
    expect(stub.requests.submit).toHaveLength(submits);
    expect(
      new Set(stub.requests.submit.map((request) => request.signature)).size,
    ).toBeLessThanOrEqual(1);
  });

  it("fails a move whose every submit answered 503 temporarily_unavailable, so it can be sent again", async () => {
    const { stub, deps, held } = setup({
      serveSubmit: () => refuse(503, "temporarily_unavailable", 1),
    });
    const quoted = await quoteHeld({ row: held, destination: FRIEND }, keys, deps);
    if (!quoted.ok) throw new Error("refused");
    expect(await sendHeld(quoted.quote, keys, deps)).toEqual({ status: "failed" });
    expect(new Set(stub.requests.submit.map((request) => request.signature)).size).toBe(1);
  });

  const stops = [
    ["a 400", refuse(400, "multi_claim")],
    ["a 401", { status: 401, body: null }],
    ["a 403", { status: 403, body: null }],
    ["a 410", refuse(410, "prepare_expired")],
  ] as const;
  const unproven = [
    ["a 200 pending", { status: 200, body: { status: "pending" } }],
    ["a plain 503", { status: 503, body: null }],
    ["a 503 claim_service_unavailable", refuse(503, "claim_service_unavailable", 1)],
    ["a 429", refuse(429, "rate_limited", 1)],
  ] as const;
  const after = [
    ["503 temporarily_unavailable", refuse(503, "temporarily_unavailable", 1)],
    ...stops,
  ] as const;

  it.each(unproven.flatMap(([first, a]) => after.map(([then, b]) => [then, first, a, b] as const)))(
    "keeps a move pending, never failed, when %s follows %s",
    async (_then, _first, first, then) => {
      const { deps, held } = setup({ serveSubmit: (n) => (n === 0 ? first : then) });
      const quoted = await quoteHeld({ row: held, destination: FRIEND }, keys, deps);
      if (!quoted.ok) throw new Error("refused");
      expect(await sendHeld(quoted.quote, keys, deps)).toEqual({ status: "pending" });
    },
  );

  it.each(stops)(
    "fails a move when %s follows only 503 temporarily_unavailable",
    async (_name, then) => {
      const { deps, held } = setup({
        serveSubmit: (n) => (n === 0 ? refuse(503, "temporarily_unavailable", 1) : then),
      });
      const quoted = await quoteHeld({ row: held, destination: FRIEND }, keys, deps);
      if (!quoted.ok) throw new Error("refused");
      expect(await sendHeld(quoted.quote, keys, deps)).toEqual({ status: "failed" });
    },
  );

  it("waits a 429's retryAfter and polls the same op again", async () => {
    const { stub, deps, held } = setup({
      serveSubmit: (n) => (n === 0 ? refuse(429, "rate_limited", 5) : undefined),
    });
    const quoted = await quoteHeld({ row: held, destination: FRIEND }, keys, deps);
    if (!quoted.ok) throw new Error("refused");
    expect(await sendHeld(quoted.quote, keys, deps)).toMatchObject({ status: "landed" });
    expect(deps.sleep).toHaveBeenCalledWith(5000);
    expect(stub.requests.submit[0]).toEqual(stub.requests.submit[1]);
  });

  it("waits retryAfter before resubmitting the same op on a 503", async () => {
    const { stub, deps, held } = setup({
      serveSubmit: (n) => (n === 0 ? refuse(503, "temporarily_unavailable", 7) : undefined),
    });
    const quoted = await quoteHeld({ row: held, destination: FRIEND }, keys, deps);
    if (!quoted.ok) throw new Error("refused");
    await sendHeld(quoted.quote, keys, deps);
    expect(deps.sleep).toHaveBeenCalledWith(7000);
    expect(stub.requests.submit[0]).toEqual(stub.requests.submit[1]);
    expect(stub.requests.submit[0]).toMatchObject({ chainId: held.chainId });
  });

  it("reads validUntil, null for native", async () => {
    const quoted = await quoteHeld({ row: row(), destination: FRIEND }, keys, setup().deps);
    if (!quoted.ok) throw new Error("refused");
    expect(quoted.quote.prepared.validUntil).toBe(1_766_000_300);
  });

  it("polls a pending move with the same op, and reports a reverted fee", async () => {
    const { stub, deps, held } = setup({
      outcomes: [
        { status: "pending" },
        { status: "pending" },
        { status: "reverted", feeCharged: 12n },
      ],
    });
    const quoted = await quoteHeld({ row: held, destination: FRIEND }, keys, deps);
    if (!quoted.ok) throw new Error("refused");
    expect(await sendHeld(quoted.quote, keys, deps)).toEqual({
      status: "reverted",
      feeCharged: 12n,
    });
    expect(new Set(stub.requests.submit.map((request) => request.signature)).size).toBe(1);
    expect(stub.requests.submit).toHaveLength(3);
  });

  it("works for a passkey identity and refuses keys that do not own the row", async () => {
    const held = row(passkey);
    const { deps } = setup({}, held);
    expect((await quoteHeld({ row: held, destination: FRIEND }, passkey, deps)).ok).toBe(true);
    expect((await quoteHeld({ row: held, destination: FRIEND }, keys, deps)).ok).toBe(false);
    expect(privateKeyToAddress(heldPrivateKey(passkey, held)).toLowerCase()).toBe(held.address);
  });
});

function rewriteTransfer(body: Record<string, unknown>, to: Address) {
  const op = body.userOperation as Record<string, unknown>;
  const transfer = encodeFunctionData({
    abi: erc20Abi,
    functionName: "transfer",
    args: [FRIEND, 990_000n],
  });
  const swapped = encodeFunctionData({
    abi: erc20Abi,
    functionName: "transfer",
    args: [to, 990_000n],
  });
  return {
    ...body,
    userOperation: {
      ...op,
      callData: (op.callData as string).replace(transfer.slice(2), swapped.slice(2)),
    },
  };
}

const BATCH_ABI = parseAbi([
  "function executeBatch((address target, uint256 value, bytes data)[] calls)",
]);

function dropLastCall(body: Record<string, unknown>) {
  const op = body.userOperation as Record<string, unknown>;
  const { args } = decodeFunctionData({ abi: BATCH_ABI, data: op.callData as Hex });
  const [calls] = args;
  return {
    ...body,
    userOperation: {
      ...op,
      callData: encodeFunctionData({
        abi: BATCH_ABI,
        functionName: "executeBatch",
        args: [calls.slice(0, -1)],
      }),
    },
  };
}
