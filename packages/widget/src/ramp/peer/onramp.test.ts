import { afterEach, describe, expect, it, vi } from "vitest";
import { createBrowserRampOperationStore, createRampClient, parseRamp } from "@xochi/client";
import { createRampEmitter } from "../../lib/rampLifecycle.js";
import {
  CLOSED_SETTLE_MS,
  createPeerOnrampProvider,
  peerIdentityAction,
  PeerIdentityRequired,
  peerVersionSupported,
  type PeerBuyerDriver,
} from "./onramp.js";
import { buyerHarness as buildHarness, SIGNAL_TX } from "../../test/buyerPort.js";
import { peerPayeeHash } from "./payeeHash.js";
import type { PeerMetadataMessage } from "@zkp2p/sdk";
import { formatUnits } from "viem";
import { peerPayable } from "./paymentGuide.js";
const identity = (platform: string): PeerMetadataMessage => ({
  platform,
  requestId: crypto.randomUUID(),
  expiresAt: Date.now() + 60_000,
  metadata: [],
});
const runtimes: ReturnType<typeof createPeerOnrampProvider>[] = [];
async function buyerHarness(...args: Parameters<typeof buildHarness>) {
  const h = await buildHarness(...args);
  runtimes.push(h.runtime);
  return h;
}
afterEach(() => {
  for (const runtime of runtimes.splice(0)) runtime.dispose();
});
const context = (revision = "0") => ({
  expected_revision: revision,
  idempotency_key: crypto.randomUUID(),
});

// Harness exports are also used by the rendered Buy tests.
describe("Peer buyer provider", () => {
  it("uses extension getState and platform minimum versions; mobile never signals", async () => {
    const h = await buyerHarness();
    h.extension.state = "needs_install";
    expect(await h.runtime.checkReadiness("wise")).toBe("peer_extension_install");
    h.extension.state = "needs_connection";
    expect(await h.runtime.checkReadiness("wise")).toBe("peer_extension_connection");
    h.extension.state = "ready";
    h.extension.version = "0.6.3";
    expect(await h.runtime.checkReadiness("wise")).toBeUndefined();
    expect(await h.runtime.checkReadiness("alipay")).toBe("peer_extension_update");
    for (const [rail, version] of [
      ["alipay", "0.6.7"],
      ["upi", "0.6.8"],
      ["monobank", "0.7.2"],
      ["xmoney", "0.7.6"],
    ])
      expect(peerVersionSupported(version, rail)).toBe(true);
    expect(peerVersionSupported("0.7.6-beta", "wise")).toBe(false);
    const mobile = createPeerOnrampProvider({
      extension: h.extension,
      driver: {} as PeerBuyerDriver,
      desktop: false,
    });
    expect(await mobile.checkReadiness("wise")).toBe("peer_desktop_extension_or_app");
    expect(h.counts().signals).toBe(0);
  });
  it("reports each checkout stage and the intent's transaction, then clears the stage", async () => {
    const h = await buyerHarness();
    await h.runtime.provider.preview(h.intent, h.offer);
    const id = h.preview.operation_id;
    const seen: (string | undefined)[] = [];
    const stop = h.runtime.onCheckout((changed) => {
      if (changed === id) seen.push(h.runtime.checkoutStage(id));
    });
    const snap = await h.runtime.provider.approve(h.preview, context());
    stop();
    expect(snap.peer.state).toBe("action_required");
    expect(seen).toEqual(["sign", "send", "confirm", undefined]);
    expect(h.runtime.signalTransaction(id)).toBe(SIGNAL_TX);
  });
  it("quotes without extension setup; approve still requires it and never signals", async () => {
    for (const state of ["needs_install", "needs_connection"] as const) {
      const h = await buyerHarness();
      h.extension.state = state;
      const preview = await h.runtime.provider.preview(h.intent, h.offer);
      expect(preview.pay.atomic).toBe(h.preview.pay.atomic);
      const snap = await h.runtime.provider.approve(h.preview, context());
      expect(snap.peer.state).toBe("failed");
      expect(h.runtime.setupRequired()).toBe(
        state === "needs_install" ? "peer_extension_install" : "peer_extension_connection",
      );
      expect(h.counts().signals).toBe(0);
    }
  });
  it("opens only from gesture and rejects mismatched capture before fulfillment", async () => {
    const h = await buyerHarness();
    await h.runtime.provider.preview(h.intent, h.offer);
    await h.runtime.provider.approve(h.preview, context());
    expect(h.extension.opens).toBe(0);
    expect(h.runtime.openFromGesture(h.preview.operation_id)).toBe(true);
    let pending = h.runtime.provider.interact(h.preview.operation_id, context());
    // Another app's result is not this capture's: ignored.
    const venmo = h.goodCapture();
    venmo.platform = "venmo";
    h.extension.deliver(venmo);
    expect(h.runtime.phase(h.preview.operation_id)).toBe("capture");
    // A lapsed result is an earlier capture's, not this one's answer: ignored.
    const lapsed = h.goodCapture();
    lapsed.expiresAt = h.clock.now - 1;
    h.extension.deliver(lapsed);
    expect(h.runtime.phase(h.preview.operation_id)).toBe("capture");
    // PeerAuth answers a capture once: an unreadable amount or currency ends it,
    // fulfilling nothing, with "Capture again".
    for (const field of ["amount", "currency"]) {
      const bad = h.goodCapture();
      bad.metadata[0][field] = "mismatch";
      h.extension.deliver(bad);
      await pending;
      expect(h.runtime.phase(h.preview.operation_id)).toBe("choose");
      expect(h.counts().fulfills).toBe(0);
      expect(h.runtime.openFromGesture(h.preview.operation_id)).toBe(true);
      pending = h.runtime.provider.interact(h.preview.operation_id, context());
    }
    // A payment to someone else is no match: the buyer may pick it, or capture again.
    const other = h.goodCapture();
    other.metadata[0].recipient = "mismatch";
    h.extension.deliver(other);
    expect((await pending).peer.state).toBe("action_required");
    expect(h.runtime.phase(h.preview.operation_id)).toBe("choose");
    expect(h.runtime.paymentMiss(h.preview.operation_id)?.reason).toBe("recipient");
    expect(h.runtime.openFromGesture(h.preview.operation_id)).toBe(true);
    pending = h.runtime.provider.interact(h.preview.operation_id, context());
    expect(h.runtime.paymentChoices(h.preview.operation_id)).toEqual([]);
    h.extension.deliver(h.goodCapture());
    expect((await pending).peer.state).toBe("action_required");
    expect(h.runtime.phase(h.preview.operation_id)).toBe("finalize");
    expect(h.counts().fulfills).toBe(0);
    h.setPayout("held");
    const held = await h.runtime.provider.interact(h.preview.operation_id, context());
    expect(held.peer).toMatchObject({ state: "processing", payout_state: "held" });
    expect(held.terminal).toBe(false);
    h.setPayout("released");
    expect((await h.runtime.provider.status(h.preview.operation_id)).peer).toMatchObject({
      state: "completed",
      payout_state: "released",
    });
    expect(h.counts()).toEqual({ signals: 1, fulfills: 1 });
  });
  it("waits on an order closed on-chain before Peer says how, and lets it be dismissed only after an hour", async () => {
    const h = await buyerHarness();
    await h.runtime.provider.preview(h.intent, h.offer);
    await h.runtime.provider.approve(h.preview, context());
    const id = h.preview.operation_id;
    // Past its expiry, then seen closed on-chain before Peer's record says how.
    h.clock.now += 24 * 3_600_000;
    h.setPayout("settling");
    expect((await h.runtime.provider.status(id)).peer.state).toBe("in_doubt");
    // Likely paid in Peer's app, maybe held: hiding it would lose the order.
    h.clock.now += CLOSED_SETTLE_MS - 1;
    expect((await h.runtime.provider.status(id)).peer.state).toBe("in_doubt");
    expect(h.runtime.dismissible(id)).toBe(false);
    // Peer's record never says (a manual release): the buyer may hide it after an hour.
    h.clock.now += 1;
    expect(h.runtime.dismissible(id)).toBe(true);
    h.setPayout("paid");
    expect((await h.runtime.provider.status(id)).peer.state).toBe("completed");
  });
  it("proves a Revolut payee by its on-chain hash, even when Peer's text for it differs", async () => {
    const h = await buyerHarness(undefined, undefined, undefined, "revolut");
    await h.runtime.provider.preview(h.intent, h.offer);
    await h.runtime.provider.approve(h.preview, context());
    const id = h.preview.operation_id;
    const payable = peerPayable(`${formatUnits(BigInt(h.preview.pay.atomic), 6)} USD`)!;
    const paid = (recipient: string) => {
      const message = h.goodCapture();
      Object.assign(message.metadata[0], {
        amount: `-${payable.minor}`,
        recipient,
        state: "COMPLETED",
        originalIndex: 2,
      });
      return message;
    };
    const capture = async (message: PeerMetadataMessage) => {
      expect(h.runtime.openFromGesture(id)).toBe(true);
      const pending = h.runtime.provider.interact(id, context());
      h.extension.deliver(message);
      await pending;
      return h.runtime.phase(id);
    };
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      // Revolut lists the handle Peer hashed ("maker7"); Peer's text for it differs.
      h.setPayeeHash(peerPayeeHash("maker7"));
      // Peer's own text for the payee, but not the account the intent pays: refused.
      expect(await capture(paid(h.privateRecipient))).toBe("choose");
      expect(h.runtime.paymentMiss(id)?.reason).toBe("recipient");
      // The account the intent pays, as Revolut lists it: proved.
      expect(await capture(paid("maker7"))).toBe("finalize");
    } finally {
      warn.mockRestore();
    }
  });
  it.each([
    ["Revolut with no known payee hash", "revolut", undefined],
    ["another rail, whose history may list a name", "wise", "0x" + "9".repeat(64)],
  ] as const)("compares handles as text for %s", async (_name, rail, payeeHash) => {
    const h = await buyerHarness(undefined, undefined, undefined, rail);
    await h.runtime.provider.preview(h.intent, h.offer);
    await h.runtime.provider.approve(h.preview, context());
    const id = h.preview.operation_id;
    h.setPayeeHash(payeeHash);
    expect(h.runtime.openFromGesture(id)).toBe(true);
    const pending = h.runtime.provider.interact(id, context());
    const message = h.goodCapture();
    if (rail === "revolut") {
      const payable = peerPayable(`${formatUnits(BigInt(h.preview.pay.atomic), 6)} USD`)!;
      Object.assign(message.metadata[0], {
        amount: `-${payable.minor}`,
        state: "COMPLETED",
        // As written, without @ and case: the text match Revolut always had.
        recipient: `@${h.privateRecipient.toUpperCase()}`,
      });
    }
    h.extension.deliver(message);
    await pending;
    expect(h.runtime.phase(id)).toBe("finalize");
  });
  it("reads a history with only older payments as nothing paid yet, not another account", async () => {
    // The owner's retest: Revolut listed 3 older transfers to other accounts;
    // the new one was still pending, so Revolut hid it (no completion date).
    const h = await buyerHarness(undefined, undefined, undefined, "revolut");
    await h.runtime.provider.preview(h.intent, h.offer);
    await h.runtime.provider.approve(h.preview, context());
    const id = h.preview.operation_id;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      expect(h.runtime.openFromGesture(id)).toBe(true);
      const pending = h.runtime.provider.interact(id, context());
      const message = h.goodCapture();
      const before = new Date(h.clock.now - 86_400_000).toISOString();
      message.metadata = [0, 1, 2].map((index) => ({
        ...message.metadata[0],
        recipient: "and7080",
        amount: "-342",
        state: "COMPLETED",
        date: before,
        originalIndex: index,
      }));
      h.extension.deliver(message);
      await pending;
      expect(h.runtime.paymentMiss(id)?.reason).toBe("date_window");
      // The way back to paying exists while the order is open, and not after.
      expect(h.runtime.canBackToPayment(id)).toBe(true);
      h.clock.now += 24 * 3_600_000;
      expect(h.runtime.canBackToPayment(id)).toBe(false);
      expect(h.runtime.backToPayment(id)).toBe(false);
      expect(warn).toHaveBeenCalledWith(
        "[xochi-widget] Peer capture: no matching payment",
        expect.stringContaining('"reasons":{"date_window":3}'),
      );
    } finally {
      warn.mockRestore();
    }
  });
  it("accepts the quote rounded up to whole cents, the amount the buyer is told to send", async () => {
    const h = await buyerHarness();
    await h.runtime.provider.preview(h.intent, h.offer);
    await h.runtime.provider.approve(h.preview, context());
    const id = h.preview.operation_id;
    expect(h.runtime.openFromGesture(id)).toBe(true);
    const pending = h.runtime.provider.interact(id, context());
    const payable = peerPayable(`${formatUnits(BigInt(h.preview.pay.atomic), 6)} USD`)!;
    const message = h.goodCapture();
    message.metadata[0].amount = payable.amount;
    h.extension.deliver(message);
    await pending;
    expect(h.runtime.phase(id)).toBe("finalize");
  });
  it("matches a Revolut payment as Revolut lists it, and proves its history index", async () => {
    const h = await buyerHarness(undefined, undefined, undefined, "revolut");
    await h.runtime.provider.preview(h.intent, h.offer);
    await h.runtime.provider.approve(h.preview, context());
    const id = h.preview.operation_id;
    expect(h.runtime.rail(id)).toBe("revolut");
    const payable = peerPayable(`${formatUnits(BigInt(h.preview.pay.atomic), 6)} USD`)!;
    const row = (amount: string, extra: Record<string, unknown> = {}) => {
      const message = h.goodCapture();
      Object.assign(message.metadata[0], {
        amount,
        // Revolut lists the payee's username: the handle Peer hashed.
        recipient: h.runtime.paymentRecipient(id)!,
        state: "COMPLETED",
        originalIndex: 7,
        ...extra,
      });
      return message;
    };
    // One capture per result (PeerAuth answers a capture once).
    const capture = async (message: ReturnType<typeof row>) => {
      expect(h.runtime.openFromGesture(id)).toBe(true);
      const pending = h.runtime.provider.interact(id, context());
      h.extension.deliver(message);
      await pending;
      return h.runtime.phase(id);
    };
    // A received payment (positive) and an unfinished one are never this payment.
    expect(await capture(row(payable.minor.toString()))).toBe("choose");
    expect(await capture(row(`-${payable.minor}`, { state: "PENDING" }))).toBe("choose");
    expect(await capture(row(`-${payable.minor}`))).toBe("finalize");
    await h.runtime.provider.interact(id, context());
    expect(h.proofs()).toEqual([{ ...h.goodCapture().metadata[0].params, index: 7 }]);
  });
  it("lists the buyer's own payments when none matched, and proves the one picked", async () => {
    const h = await buyerHarness();
    await h.runtime.provider.preview(h.intent, h.offer);
    await h.runtime.provider.approve(h.preview, context());
    const id = h.preview.operation_id;
    expect(h.runtime.openFromGesture(id)).toBe(true);
    const pending = h.runtime.provider.interact(id, context());
    // Paid in SGD, as on the live 0.19.18 purchase; an older payment is not listed.
    const message = h.goodCapture();
    const sgd = { ...message.metadata[0], currency: "SGD", amount: "3.09119" };
    const before = {
      ...message.metadata[0],
      date: new Date(Date.parse(message.metadata[0].date!) - 3_600_000).toISOString(),
    };
    message.metadata = [sgd, before];
    h.extension.deliver(message);
    expect((await pending).peer.state).toBe("action_required");
    expect(h.runtime.phase(id)).toBe("choose");
    expect(h.runtime.paymentMiss(id)).toEqual({ reason: "currency", currencies: ["SGD"] });
    const choices = h.runtime.paymentChoices(id);
    expect(choices).toEqual([
      {
        key: expect.any(String),
        amount: "3.09119",
        currency: "SGD",
        at: Date.parse(sgd.date!),
        payee: h.privateRecipient,
      },
    ]);
    // Nothing private reaches the list: no params, no session material.
    expect(JSON.stringify(choices)).not.toContain(h.privateMaterial);
    expect(() => h.runtime.choosePayment(id, "not-a-key")).toThrow("invalid_request");
    expect(h.runtime.choosePayment(id, choices[0].key).peer.state).toBe("action_required");
    expect(h.runtime.phase(id)).toBe("finalize");
    await h.runtime.provider.interact(id, context());
    expect(h.proofs()).toEqual([sgd.params]);
    expect(h.counts().fulfills).toBe(1);
  });
  it.each([
    ["Peer refuses the proof", new Error("attestation_refused"), "refused"],
    ["the wallet check stops it before sending", new Error("fulfill_not_sent"), "not_sent"],
  ] as const)(
    "keeps the order open when %s, so the buyer can capture again",
    async (_name, error, reason) => {
      const h = await buyerHarness();
      await h.runtime.provider.preview(h.intent, h.offer);
      await h.runtime.provider.approve(h.preview, context());
      const id = h.preview.operation_id;
      expect(h.runtime.openFromGesture(id)).toBe(true);
      const pending = h.runtime.provider.interact(id, context());
      h.extension.deliver(h.goodCapture());
      await pending;
      h.failFulfill(error);
      const snap = await h.runtime.provider.interact(id, context());
      expect(snap.peer.state).toBe("action_required");
      expect(h.runtime.phase(id)).toBe("choose");
      expect(h.runtime.paymentMiss(id)?.reason).toBe(reason);
      expect(h.runtime.paymentChoices(id)).toEqual([]);
      // A status read leaves it there; capturing again works.
      await h.runtime.provider.status(id);
      expect(h.runtime.phase(id)).toBe("choose");
      expect(h.runtime.openFromGesture(id)).toBe(true);
      const again = h.runtime.provider.interact(id, context());
      h.extension.deliver(h.goodCapture());
      await again;
      expect(h.runtime.phase(id)).toBe("finalize");
    },
  );
  it("keeps the proof after a wallet no, so Confirm payment works again", async () => {
    const h = await buyerHarness();
    await h.runtime.provider.preview(h.intent, h.offer);
    await h.runtime.provider.approve(h.preview, context());
    const id = h.preview.operation_id;
    expect(h.runtime.openFromGesture(id)).toBe(true);
    const pending = h.runtime.provider.interact(id, context());
    h.extension.deliver(h.goodCapture());
    await pending;
    h.failFulfill(Object.assign(new Error("User rejected the request."), { code: 4001 }));
    expect((await h.runtime.provider.interact(id, context())).peer.state).toBe("action_required");
    expect(h.runtime.phase(id)).toBe("finalize");
    expect(h.runtime.paymentMiss(id)).toBeUndefined();
    await h.runtime.provider.interact(id, context());
    expect(h.counts().fulfills).toBe(1);
  });
  it("lists only payments the capture can prove, and none after its session lapsed", async () => {
    const h = await buyerHarness();
    await h.runtime.provider.preview(h.intent, h.offer);
    await h.runtime.provider.approve(h.preview, context());
    const id = h.preview.operation_id;
    expect(h.runtime.openFromGesture(id)).toBe(true);
    const pending = h.runtime.provider.interact(id, context());
    const message = h.goodCapture();
    const row = message.metadata[0];
    message.metadata = [
      { ...row, currency: "SGD" },
      // Not in the capture's own params: Peer could never verify it.
      { ...row, currency: "EUR", params: { selection: "other" } },
    ];
    h.extension.deliver(message);
    await pending;
    const choices = h.runtime.paymentChoices(id);
    expect(choices.map((choice) => choice.currency)).toEqual(["SGD"]);
    h.clock.now = message.expiresAt + 1;
    h.runtime.choosePayment(id, choices[0].key);
    expect(h.runtime.phase(id)).toBe("choose");
    expect(h.runtime.paymentMiss(id)?.reason).toBe("capture_expired");
    expect(h.runtime.paymentChoices(id)).toEqual([]);
    expect(h.counts().fulfills).toBe(0);
  });
  it("names two exact matches as ambiguous, whatever else missed", async () => {
    const h = await buyerHarness();
    await h.runtime.provider.preview(h.intent, h.offer);
    await h.runtime.provider.approve(h.preview, context());
    const id = h.preview.operation_id;
    expect(h.runtime.openFromGesture(id)).toBe(true);
    const pending = h.runtime.provider.interact(id, context());
    const message = h.goodCapture();
    const row = message.metadata[0];
    message.metadata = [row, { ...row }, { ...row, currency: "SGD" }];
    h.extension.deliver(message);
    await pending;
    expect(h.runtime.paymentMiss(id)?.reason).toBe("ambiguous_rows");
  });
  it("words a Peer support mail with the order link and the issue", async () => {
    const h = await buyerHarness();
    await h.runtime.provider.preview(h.intent, h.offer);
    const id = h.preview.operation_id;
    expect(h.runtime.supportLink(id, "x")).toBeUndefined();
    await h.runtime.provider.approve(h.preview, context());
    const link = new URL(h.runtime.supportLink(id, "Paid in SGD, not USD.")!);
    expect(link.protocol).toBe("mailto:");
    expect(link.pathname).toBe("support@peer.xyz");
    expect(link.searchParams.get("subject")).toBe(`Report an issue: ${h.privateHash}`);
    expect(link.searchParams.get("body")).toBe(
      `Order link (peer.xyz URL): https://app.peer.xyz/explorer/buy/${h.privateHash}\n\nIssue: Paid in SGD, not USD.\n`,
    );
  });
  it("logs why a captured history has no matching payment, in bounded codes", async () => {
    const h = await buyerHarness();
    await h.runtime.provider.preview(h.intent, h.offer);
    await h.runtime.provider.approve(h.preview, context());
    const id = h.preview.operation_id;
    expect(h.runtime.openFromGesture(id)).toBe(true);
    // Disposed with its capture still open: its rejection is the dispose's.
    h.runtime.provider.interact(id, context()).catch(() => {});
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const sgd = h.goodCapture();
      sgd.metadata[0].currency = "SGD";
      h.extension.deliver(sgd);
      expect(h.runtime.phase(id)).toBe("capture");
      const [label, detail] = warn.mock.calls.at(-1)!;
      expect(label).toBe("[xochi-widget] Peer capture: no matching payment");
      expect(JSON.parse(detail as string)).toEqual({
        rail: "wise",
        reason: "no_row",
        rows: 1,
        matched: 0,
        reasons: { currency: 1 },
        currencies: ["SGD"],
        expected: "USD",
        payee: "text",
        choices: 1,
      });
      // No payee, amount, date or params reach the log.
      expect(detail).not.toContain(h.privateRecipient);
      expect(detail).not.toContain(h.privateMaterial);
    } finally {
      warn.mockRestore();
    }
  });
  it.each([
    [undefined, "https://attestation-service.zkp2p.xyz"],
    ["staging", "https://attestation-service-staging.zkp2p.xyz"],
    ["preproduction", "https://attestation-service.zkp2p.xyz"],
  ] as const)(
    "opens Buyer TEE capture for %s at the selected attestor",
    async (environment, origin) => {
      const h = await buyerHarness();
      const runtime = h.createRuntime(undefined, false, environment);
      runtimes.push(runtime);
      const authenticate = vi.spyOn(h.extension, "authenticate");
      await runtime.provider.preview(h.intent, h.offer);
      await runtime.provider.approve(h.preview, context());
      expect(runtime.openFromGesture(h.preview.operation_id)).toBe(true);
      expect(authenticate).toHaveBeenCalledExactlyOnceWith({
        platform: "wise",
        actionType: "transfer_wise",
        captureMode: "buyerTee",
        attestationServiceUrl: origin,
        callerAddress: h.intent.recipient,
      });
    },
  );
  it("does not signal expired quotes or reopen expired intents", async () => {
    const h = await buyerHarness();
    await h.runtime.provider.preview(h.intent, h.offer);
    h.clock.now += 21_000;
    const snapshot = await h.runtime.provider.approve(h.preview, context());
    expect(snapshot.peer).toMatchObject({
      state: "failed",
      failure_code: "quote_expired",
      recoverable: false,
    });
    expect(h.counts().signals).toBe(0);
  });
  it("rejects a mismatched quote ID before the wallet boundary", async () => {
    const h = await buyerHarness();
    const preview = await h.runtime.provider.preview(h.intent, h.offer);
    await expect(
      h.runtime.provider.approve({ ...preview, quote_id: crypto.randomUUID() }, context()),
    ).rejects.toThrow("quote_expired");
    expect(h.counts().signals).toBe(0);
  });
  it("does not signal if the quote expires during the final extension check", async () => {
    const h = await buyerHarness();
    vi.spyOn(h.extension, "getVersion").mockImplementationOnce(async () => {
      h.clock.now += 20_001;
      return h.extension.version;
    });
    const preview = await h.runtime.provider.preview(h.intent, h.offer);
    const snapshot = await h.runtime.provider.approve(preview, context());
    expect(snapshot.peer).toMatchObject({ state: "failed", failure_code: "quote_expired" });
    expect(h.counts()).toEqual({ signals: 0, fulfills: 0 });
  });
  it("asks for payment-account enrollment when Peer requires it, then enrolls from one capture", async () => {
    const h = await buyerHarness();
    h.setSignalError(new PeerIdentityRequired());
    await h.runtime.provider.preview(h.intent, h.offer);
    const snapshot = await h.runtime.provider.approve(h.preview, context());
    expect(snapshot.peer.state).toBe("failed");
    expect(h.runtime.setupRequired()).toBe("peer_identity_enrollment");
    expect(JSON.stringify(snapshot)).not.toContain("identity");

    const authenticate = vi.spyOn(h.extension, "authenticate");
    const enrolled = h.runtime.enrollFromGesture(h.preview.operation_id);
    // The extension opens synchronously, inside the click.
    expect(authenticate).toHaveBeenCalledWith({
      platform: "wise",
      actionType: "register_wise",
      captureMode: "buyerTee",
      attestationServiceUrl: "https://attestation-service.zkp2p.xyz",
      callerAddress: h.intent.recipient,
    });
    const params = { PROFILE_ID: "123" };
    // Another rail's capture and an ambiguous one are ignored.
    h.extension.deliver({
      ...identity("venmo"),
      buyerTeeCapture: { encryptedSessionMaterial: "x" },
    });
    h.extension.deliver({
      ...identity("wise"),
      buyerTeeCapture: { encryptedSessionMaterial: "x", params: [{ a: "1" }, { a: "2" }] },
    });
    expect(h.enrollments).toHaveLength(0);
    h.extension.deliver({
      ...identity("wise"),
      buyerTeeCapture: { encryptedSessionMaterial: "sealed", params: [params] },
    });
    await enrolled;
    expect(h.enrollments).toEqual([
      { rail: "wise", capture: { encryptedSessionMaterial: "sealed", params } },
    ]);
    expect(h.runtime.setupRequired()).toBeUndefined();
    // Enrollment does not resume the refused checkout; it signaled once.
    expect(h.counts().signals).toBe(1);
    await expect(h.runtime.enrollFromGesture(h.preview.operation_id)).rejects.toThrow();
  });
  it("enrolls only rails with a documented standalone identity action", () => {
    expect(peerIdentityAction("revolut")).toBe("register_revolut");
    expect(peerIdentityAction("wise")).toBe("register_wise");
    // Zelle's identity action is bank-specific.
    expect(peerIdentityAction("zelle")).toBeUndefined();
  });
  it("keeps a recovered intent without payment instructions in doubt after a status check", async () => {
    const h = await buyerHarness();
    const runtime = createPeerOnrampProvider({
      extension: h.extension,
      now: () => h.clock.now,
      driver: {
        async quote() {
          throw new Error("unexpected quote");
        },
        async fulfill() {
          throw new Error("unexpected fulfillment");
        },
        async status() {
          return "pending";
        },
        async resume() {
          return {
            kind: "active",
            intentHash: "synthetic-intent",
            signaledAt: h.clock.now,
            expiresAt: h.clock.now + 60_000,
          };
        },
      },
    });
    runtimes.push(runtime);
    const id = h.preview.operation_id;
    await runtime.resume(id, {
      wallet: h.intent.recipient,
      rail: h.offer.rail.id,
      pay: h.preview.pay,
      receive: h.preview.receive,
      quoteExpiresAt: h.preview.expires_at,
      approvedAfter: h.clock.now,
    });
    expect((await runtime.provider.status(id)).peer.state).toBe("in_doubt");
    expect(runtime.phase(id)).toBe("processing");
    expect(runtime.paymentRecipient(id)).toBe("");
  });
  it("reads a resumed intent's instructions only on the buyer's action, then offers payment", async () => {
    const h = await buyerHarness();
    const revealPayee = vi.fn(async () => "@payee-handle");
    const runtime = createPeerOnrampProvider({
      extension: h.extension,
      now: () => h.clock.now,
      driver: {
        async quote() {
          throw new Error("unexpected quote");
        },
        async fulfill() {
          throw new Error("unexpected fulfillment");
        },
        async status() {
          return "pending";
        },
        async resume() {
          return {
            kind: "active",
            intentHash: "synthetic-intent",
            signaledAt: h.clock.now,
            expiresAt: h.clock.now + 60_000,
          };
        },
        revealPayee,
      },
    });
    runtimes.push(runtime);
    const id = h.preview.operation_id;
    await runtime.resume(id, {
      wallet: h.intent.recipient,
      rail: h.offer.rail.id,
      pay: h.preview.pay,
      receive: h.preview.receive,
      quoteExpiresAt: h.preview.expires_at,
      approvedAfter: h.clock.now,
    });
    // Load and its automatic status checks never sign: still in doubt, no read.
    expect((await runtime.provider.status(id)).peer.state).toBe("in_doubt");
    expect((await runtime.provider.status(id)).peer.state).toBe("in_doubt");
    expect(revealPayee).not.toHaveBeenCalled();
    // The buyer's action: one read, then the payment step with its instructions.
    await runtime.revealPayment(id);
    expect(revealPayee).toHaveBeenCalledExactlyOnceWith("synthetic-intent");
    expect((await runtime.provider.status(id)).peer.state).toBe("action_required");
    expect(runtime.phase(id)).toBe("payment");
    expect(runtime.paymentRecipient(id)).toBe("@payee-handle");
    await runtime.revealPayment(id);
    expect(revealPayee).toHaveBeenCalledOnce();
  });
  it("keeps a fresh intent signaled without its payee for the buyer's own reveal", async () => {
    const h = await buyerHarness();
    let signals = 0;
    const reveals: string[] = [];
    const runtime = createPeerOnrampProvider({
      extension: h.extension,
      desktop: true,
      now: () => h.clock.now,
      driver: {
        async quote() {
          // Peer's /v3/sign carries no payee: it is revealed to the intent's owner only.
          return {
            preview: h.preview,
            paymentRecipient: "",
            async signal() {
              signals++;
              return { intentHash: "fresh-intent", expiresAt: h.clock.now + 120_000 };
            },
          };
        },
        async fulfill() {
          throw new Error("unexpected fulfillment");
        },
        async status() {
          return "pending";
        },
        async revealPayee(hash) {
          reveals.push(hash);
          return "mfdroo";
        },
      },
    });
    runtimes.push(runtime);
    const id = h.preview.operation_id;
    await runtime.provider.preview(h.intent, h.offer);
    const signaled = await runtime.provider.approve(h.preview, context());
    // Signaled, never failed or re-signaled: in doubt until the buyer asks.
    expect(signaled.peer.state).toBe("in_doubt");
    expect(signals).toBe(1);
    expect(runtime.paymentRecipient(id)).toBe("");
    expect((await runtime.provider.status(id)).peer.state).toBe("in_doubt");
    expect(reveals).toEqual([]);
    await runtime.revealPayment(id);
    expect(reveals).toEqual(["fresh-intent"]);
    expect((await runtime.provider.status(id)).peer.state).toBe("action_required");
    expect(runtime.phase(id)).toBe("payment");
    expect(runtime.paymentRecipient(id)).toBe("mfdroo");
    expect(signals).toBe(1);
  });
  it("ends a payee-pending purchase as expired once its intent expires", async () => {
    const h = await buyerHarness();
    const runtime = createPeerOnrampProvider({
      extension: h.extension,
      desktop: true,
      now: () => h.clock.now,
      driver: {
        async quote() {
          return {
            preview: h.preview,
            paymentRecipient: "",
            async signal() {
              return { intentHash: "fresh-intent", expiresAt: h.clock.now + 60_000 };
            },
          };
        },
        async fulfill() {
          throw new Error("unexpected fulfillment");
        },
        async status() {
          return "pending";
        },
        async revealPayee() {
          return undefined;
        },
      },
    });
    runtimes.push(runtime);
    const id = h.preview.operation_id;
    await runtime.provider.preview(h.intent, h.offer);
    await runtime.provider.approve(h.preview, context());
    expect((await runtime.provider.status(id)).peer.state).toBe("in_doubt");
    h.clock.now += 60_001;
    const expired = await runtime.provider.status(id);
    expect(expired.peer).toMatchObject({ state: "failed", failure_code: "quote_expired" });
    expect(runtime.paymentRecipient(id)).toBe("");
  });
  it("offers cancel only for an open, unpaid intent", async () => {
    const h = await buyerHarness();
    await h.runtime.provider.preview(h.intent, h.offer);
    const id = h.preview.operation_id;
    // Not signaled yet: nothing to cancel.
    expect(h.runtime.canCancel(id)).toBe(false);
    await h.runtime.provider.approve(h.preview, context());
    expect(h.runtime.canCancel(id)).toBe(true);
    // A capture under way means a payment may be in flight: no cancel.
    expect(h.runtime.openFromGesture(id)).toBe(true);
    expect(h.runtime.canCancel(id)).toBe(false);
    const pending = h.runtime.provider.interact(id, context());
    h.extension.deliver(h.goodCapture());
    await pending;
    expect(h.runtime.canCancel(id)).toBe(false);
  });
  it("never offers cancel again after a capture that did not complete", async () => {
    const h = await buyerHarness();
    await h.runtime.provider.preview(h.intent, h.offer);
    const id = h.preview.operation_id;
    await h.runtime.provider.approve(h.preview, context());
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      expect(h.runtime.openFromGesture(id)).toBe(true);
      const pending = h.runtime.provider.interact(id, context());
      // The capture window closes unaccepted (the buyer left Peer).
      await vi.advanceTimersByTimeAsync(10 * 60_000);
      await pending;
    } finally {
      vi.useRealTimers();
    }
    // A status read puts the same intent back at its payment step; the buyer
    // may have paid, so cancel stays withdrawn.
    expect((await h.runtime.provider.status(id)).peer.state).toBe("action_required");
    expect(h.runtime.phase(id)).toBe("payment");
    expect(h.runtime.canCancel(id)).toBe(false);
  });
  it("offers cancel on a resumed purchase whose intent is open", async () => {
    const h = await buyerHarness();
    await h.runtime.provider.preview(h.intent, h.offer);
    await h.runtime.provider.approve(h.preview, context());
    const id = h.preview.operation_id;
    const reloaded = h.createRuntime();
    runtimes.push(reloaded);
    await reloaded.resume(id, {
      wallet: h.intent.recipient,
      rail: h.offer.rail.id,
      pay: h.preview.pay,
      receive: h.preview.receive,
      quoteExpiresAt: h.preview.expires_at,
      approvedAfter: h.clock.now - 1,
    });
    await reloaded.provider.status(id);
    expect(reloaded.canCancel(id)).toBe(true);
  });
  it("leaves an unconfirmed cancel in doubt, never payable again", async () => {
    const h = await buyerHarness();
    const runtime = createPeerOnrampProvider({
      extension: h.extension,
      desktop: true,
      now: () => h.clock.now,
      driver: {
        async quote() {
          return {
            preview: h.preview,
            paymentRecipient: "payee",
            async signal() {
              return { intentHash: "fresh-intent", expiresAt: h.clock.now + 60_000 };
            },
          };
        },
        async fulfill() {
          throw new Error("unexpected fulfillment");
        },
        async status() {
          return "pending";
        },
        async cancel(_hash, onSent) {
          onSent?.();
          throw new Error("receipt timeout");
        },
      },
    });
    runtimes.push(runtime);
    const id = h.preview.operation_id;
    await runtime.provider.preview(h.intent, h.offer);
    await runtime.provider.approve(h.preview, context());
    expect(runtime.canCancel(id)).toBe(true);
    const after = await runtime.cancelPurchase(id);
    expect(after.peer.state).toBe("in_doubt");
    expect(runtime.cancelPending(id)).toBe(true);
    // A pending intent on chain never returns it to its payment step.
    expect((await runtime.provider.status(id)).peer.state).not.toBe("action_required");
    expect(runtime.canCancel(id)).toBe(false);
  });
  it("reads a wallet error after the prompt as a possibly sent cancel", async () => {
    const h = await buyerHarness();
    const runtime = createPeerOnrampProvider({
      extension: h.extension,
      desktop: true,
      now: () => h.clock.now,
      driver: {
        async quote() {
          return {
            preview: h.preview,
            paymentRecipient: "payee",
            async signal() {
              return { intentHash: "fresh-intent", expiresAt: h.clock.now + 60_000 };
            },
          };
        },
        async fulfill() {
          throw new Error("unexpected fulfillment");
        },
        async status() {
          return "pending";
        },
        async cancel(_hash, onSending) {
          onSending?.();
          throw new Error("relay timeout");
        },
      },
    });
    runtimes.push(runtime);
    const id = h.preview.operation_id;
    await runtime.provider.preview(h.intent, h.offer);
    await runtime.provider.approve(h.preview, context());
    expect((await runtime.cancelPurchase(id)).peer.state).toBe("in_doubt");
    expect(runtime.cancelPending(id)).toBe(true);
    expect((await runtime.provider.status(id)).peer.state).not.toBe("action_required");
  });
  it("leaves a purchase as it was when the wallet refuses the cancel", async () => {
    const h = await buyerHarness();
    const runtime = createPeerOnrampProvider({
      extension: h.extension,
      desktop: true,
      now: () => h.clock.now,
      driver: {
        async quote() {
          return {
            preview: h.preview,
            paymentRecipient: "payee",
            async signal() {
              return { intentHash: "fresh-intent", expiresAt: h.clock.now + 60_000 };
            },
          };
        },
        async fulfill() {
          throw new Error("unexpected fulfillment");
        },
        async status() {
          return "pending";
        },
        async cancel(_hash, onSending) {
          onSending?.();
          throw Object.assign(new Error("User rejected the request."), { code: 4001 });
        },
      },
    });
    runtimes.push(runtime);
    const id = h.preview.operation_id;
    await runtime.provider.preview(h.intent, h.offer);
    await runtime.provider.approve(h.preview, context());
    await expect(runtime.cancelPurchase(id)).rejects.toThrow("User rejected");
    expect((await runtime.provider.status(id)).peer.state).toBe("action_required");
    expect(runtime.canCancel(id)).toBe(true);
    expect(runtime.cancelPending(id)).toBe(false);
  });
  it("lets only an unknown purchase with nothing in flight be dismissed", async () => {
    const h = await buyerHarness();
    await h.runtime.provider.preview(h.intent, h.offer);
    const id = h.preview.operation_id;
    await h.runtime.provider.approve(h.preview, context());
    // Open and payable: not dismissible.
    expect(h.runtime.dismissible(id)).toBe(false);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      expect(h.runtime.openFromGesture(id)).toBe(true);
      const pending = h.runtime.provider.interact(id, context());
      await vi.advanceTimersByTimeAsync(10 * 60_000);
      await pending;
    } finally {
      vi.useRealTimers();
    }
    // In doubt after a capture that timed out: the buyer may have paid.
    expect((await h.runtime.provider.status(id)).peer.state).not.toBe("completed");
    expect(h.runtime.dismissible(id)).toBe(false);
    // Nothing loaded at all: dismissible.
    expect(h.runtime.dismissible("not-loaded")).toBe(true);
  });
  it("offers no cancel once the intent has expired", async () => {
    const h = await buyerHarness();
    await h.runtime.provider.preview(h.intent, h.offer);
    const id = h.preview.operation_id;
    await h.runtime.provider.approve(h.preview, context());
    h.clock.now += 120_001;
    expect(h.runtime.canCancel(id)).toBe(false);
    await expect(h.runtime.cancelPurchase(id)).rejects.toThrow("invalid_request");
    expect(h.cancels()).toBe(0);
  });
  it("cancels a signaled purchase whose payee is still pending", async () => {
    const h = await buyerHarness();
    let cancels = 0;
    const runtime = createPeerOnrampProvider({
      extension: h.extension,
      desktop: true,
      now: () => h.clock.now,
      driver: {
        async quote() {
          return {
            preview: h.preview,
            paymentRecipient: "",
            async signal() {
              return { intentHash: "fresh-intent", expiresAt: h.clock.now + 60_000 };
            },
          };
        },
        async fulfill() {
          throw new Error("unexpected fulfillment");
        },
        async status() {
          return "pending";
        },
        async revealPayee() {
          return undefined;
        },
        async cancel(hash) {
          expect(hash).toBe("fresh-intent");
          cancels++;
        },
      },
    });
    runtimes.push(runtime);
    const id = h.preview.operation_id;
    await runtime.provider.preview(h.intent, h.offer);
    await runtime.provider.approve(h.preview, context());
    expect(runtime.canCancel(id)).toBe(true);
    const closed = await runtime.cancelPurchase(id);
    expect(cancels).toBe(1);
    expect(closed.peer).toMatchObject({ state: "failed", recoverable: false });
    expect(closed.terminal).toBe(true);
    expect((await runtime.provider.status(id)).peer.state).toBe("failed");
  });
  it("never reads instructions for a purchase it did not resume, or past its expiry", async () => {
    const h = await buyerHarness();
    const revealPayee = vi.fn(async () => "@payee-handle");
    const runtime = createPeerOnrampProvider({
      extension: h.extension,
      now: () => h.clock.now,
      driver: {
        async quote() {
          throw new Error("unexpected quote");
        },
        async fulfill() {},
        async status() {
          return "pending";
        },
        async resume() {
          return {
            kind: "active",
            intentHash: "synthetic-intent",
            signaledAt: h.clock.now,
            expiresAt: h.clock.now + 60_000,
          };
        },
        revealPayee,
      },
    });
    runtimes.push(runtime);
    await runtime.revealPayment("unknown");
    const id = h.preview.operation_id;
    await runtime.resume(id, {
      wallet: h.intent.recipient,
      rail: h.offer.rail.id,
      pay: h.preview.pay,
      receive: h.preview.receive,
      quoteExpiresAt: h.preview.expires_at,
      approvedAfter: h.clock.now,
    });
    h.clock.now += 60_001;
    await runtime.revealPayment(id);
    expect(revealPayee).not.toHaveBeenCalled();
  });
  it("keeps a purchase whose signaled intent expired recoverable: fiat may be in flight", async () => {
    const h = await buyerHarness();
    const runtime = createPeerOnrampProvider({
      extension: h.extension,
      now: () => h.clock.now,
      driver: {
        async quote() {
          throw new Error("unexpected quote");
        },
        async fulfill() {},
        async status() {
          return "pending";
        },
        async resume() {
          return { kind: "expired" };
        },
      },
    });
    runtimes.push(runtime);
    const id = h.preview.operation_id;
    await runtime.resume(id, {
      wallet: h.intent.recipient,
      rail: h.offer.rail.id,
      pay: h.preview.pay,
      receive: h.preview.receive,
      quoteExpiresAt: h.preview.expires_at,
      approvedAfter: h.clock.now,
    });
    const snapshot = await runtime.provider.status(id);
    expect(snapshot.peer).toMatchObject({
      state: "failed",
      failure_code: "quote_expired",
      recoverable: true,
    });
    expect(snapshot.terminal).toBe(false);
    expect(snapshot.allowed_actions).toEqual(["check_status"]);
    // A status check changes nothing: the warning stays until the buyer closes it.
    const checked = await runtime.provider.recover(id, "check_status", context());
    expect(checked.peer).toMatchObject({ state: "failed", recoverable: true });
    // "Didn’t pay. Close": final from then on, so a new purchase can start.
    const closed = await runtime.provider.recover(id, "recover_peer", context());
    expect(closed.peer).toMatchObject({
      state: "failed",
      failure_code: "quote_expired",
      recoverable: false,
    });
    expect(closed.terminal).toBe(true);
    expect(closed.allowed_actions).toEqual([]);
  });
  it("runs S4 with persisted sanitized records and frame-minted lifecycle events", async () => {
    // S4 uses the real clock for quote validation; keep the fixture comfortably fresh.
    const h = await buyerHarness(Date.now());
    const saved = new Map<string, string>();
    const store = createBrowserRampOperationStore({
      storage: {
        getItem: (key) => saved.get(key) ?? null,
        setItem: (key, value) => {
          saved.set(key, value);
        },
      },
      locks: {
        request: (async (_name: string, callback: () => unknown) =>
          callback()) as LockManager["request"],
      },
    });
    const client = createRampClient({ peer: h.runtime.provider, store });
    const events: unknown[] = [];
    const emitter = createRampEmitter("onramp", {
      emit: (event) => {
        events.push(event);
      },
    });
    const quote = await client.preview(h.intent, h.offer.offer_id, h.offer.capability_revision);
    let snapshot = await client.approve(
      quote.operation_id,
      quote.quote_id,
      [
        ...quote.disclosures.public_state,
        ...quote.disclosures.identity_visible_to,
        ...quote.disclosures.liveness_dependencies,
      ],
      context(),
    );
    emitter.status(snapshot.peer.state);
    expect(snapshot.peer.state).toBe("action_required");
    expect(h.runtime.openFromGesture(quote.operation_id)).toBe(true);
    const capture = client.interact(quote.operation_id, {}, context(snapshot.revision));
    h.extension.deliver(h.goodCapture());
    snapshot = await capture;
    h.setPayout("paid");
    snapshot = await client.interact(quote.operation_id, {}, context(snapshot.revision));
    emitter.status(snapshot.peer.state);
    emitter.terminal(snapshot.peer.state);
    expect(snapshot.peer.state).toBe("completed");
    expect(parseRamp(snapshot).ok).toBe(true);
    const output = JSON.stringify([events, [...saved.values()]]);
    for (const forbidden of [
      h.privateHash,
      h.privateRecipient,
      h.privateMaterial,
      "encryptedSessionMaterial",
      "paymentRecipient",
      "buyerTeeCapture",
      "requestId",
      "params",
      "authorization",
      "cookie",
      "credential",
      "proof",
      "signature",
    ])
      expect(output).not.toContain(forbidden);
    for (const event of events as Record<string, unknown>[]) {
      expect(
        Object.keys(event).every((key) => ["name", "rampRef", "direction", "peer"].includes(key)),
      ).toBe(true);
      expect(event.rampRef).toBe(emitter.rampRef);
    }
  });
});
