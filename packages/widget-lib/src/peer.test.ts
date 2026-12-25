/**
 * The Peer extension bridge (peer.ts) end to end: `createXochiWidget` with
 * `peerExtension` in this jsdom page, `connectToHost` in its iframe, every
 * message a real `MessageEvent` relayed as a browser would (see
 * bridge.test.ts for `intercept`).
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  connectToHost,
  createXochiWidget,
  MAX_PEER_IN_FLIGHT,
  MAX_PEER_METADATA_LENGTH,
  PEER_CAPTURE_WINDOW_MS,
  PEER_ENROLL_CAPTURE_WINDOW_MS,
  RPC_ERROR,
  type HostConnection,
  type PeerAuthenticate,
  type PeerExtensionHost,
  type PeerMetadata,
  type XochiWidgetOptions,
} from "./index.js";

const WIDGET = "https://widget.xochi.fi";
const HOST = "https://xochi.fi";
const ACCOUNT = "0x70997970c51812dc3a010c7d01b50e0d17dc79c8";
const AUTH: PeerAuthenticate = {
  platform: "wise",
  actionType: "transfer_wise",
  captureMode: "buyerTee",
  attestationServiceUrl: "https://attestation-service.zkp2p.xyz",
  callerAddress: ACCOUNT,
};

/** A Peer extension in the host page: records calls, delivers captures on demand. */
class TestExtension implements PeerExtensionHost {
  state = "ready";
  available = true;
  readonly calls: string[] = [];
  readonly authenticated: unknown[] = [];
  readonly callbacks = new Set<(message: unknown) => void>();
  isAvailable() {
    return this.available;
  }
  async getState() {
    this.calls.push("getState");
    return this.state;
  }
  async getVersion() {
    this.calls.push("getVersion");
    return "0.7.6";
  }
  async requestConnection() {
    this.calls.push("requestConnection");
    return true;
  }
  authenticate(params: PeerAuthenticate) {
    this.calls.push("authenticate");
    this.authenticated.push(params);
  }
  onMetadataMessage(callback: (message: unknown) => void) {
    this.callbacks.add(callback);
    return () => {
      this.callbacks.delete(callback);
    };
  }
  deliver(message: unknown) {
    for (const callback of this.callbacks) callback(message);
  }
}

const restore: (() => void)[] = [];
afterEach(() => {
  for (const undo of restore.splice(0)) undo();
  document.body.replaceChildren();
  vi.useRealTimers();
});

function intercept(win: Window, ownOrigin: string, from: { origin: string; source: Window }) {
  const original = Object.getOwnPropertyDescriptor(win, "postMessage");
  Object.defineProperty(win, "postMessage", {
    configurable: true,
    writable: true,
    value: (message: unknown, targetOrigin: string) => {
      if (targetOrigin !== "*" && targetOrigin !== ownOrigin) return;
      const data: unknown = structuredClone(message);
      queueMicrotask(() =>
        win.dispatchEvent(
          new MessageEvent("message", { data, origin: from.origin, source: from.source }),
        ),
      );
    },
  });
  restore.push(() => {
    if (original) Object.defineProperty(win, "postMessage", original);
    else Reflect.deleteProperty(win, "postMessage");
  });
}

function mount(
  options: Partial<XochiWidgetOptions> = {},
  frame: { accepts?: (origin: string) => boolean; frameOrigin?: string } = {},
) {
  const container = document.createElement("div");
  document.body.append(container);
  const widget = createXochiWidget(container, { params: {}, ...options });
  restore.push(() => widget.destroy());
  const iframe = container.querySelector("iframe")!;
  const frameWin = iframe.contentWindow!;
  const hostWin = frameWin.parent;
  const frameOrigin = frame.frameOrigin ?? WIDGET;
  intercept(frameWin, frameOrigin, { origin: HOST, source: hostWin });
  intercept(hostWin, HOST, { origin: frameOrigin, source: frameWin });
  const connection = connectToHost({
    window: frameWin,
    acceptsPeerExtensionFrom: frame.accepts ?? ((origin) => origin === HOST),
  });
  if (connection === null) throw new Error("not framed");
  restore.push(() => connection.destroy());
  return { widget, connection, frameWin, hostWin };
}

/** Resolves once the frame's handshake has settled (theme is posted after the ack). */
async function settled(connection: HostConnection): Promise<void> {
  for (let i = 0; i < 20 && connection.hostProtocol() === "pending"; i++)
    await new Promise((resolve) => setTimeout(resolve, 0));
  for (let i = 0; i < 10; i++) await Promise.resolve();
}

/** The host's answer to a raw `xochi:peer` the frame could send. */
function rawPeer(
  frameWin: Window,
  hostWin: Window,
  request: Record<string, unknown>,
): Promise<{ result?: unknown; error?: { code: number; message: string } } | "silent"> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      frameWin.removeEventListener("message", onMessage);
      resolve("silent");
    }, 50);
    const onMessage = (event: MessageEvent) => {
      const data = event.data as Record<string, unknown>;
      if (data.type !== "xochi:rpc:result" || data.id !== request.id) return;
      clearTimeout(timer);
      frameWin.removeEventListener("message", onMessage);
      resolve(data as { result?: unknown; error?: { code: number; message: string } });
    };
    frameWin.addEventListener("message", onMessage);
    hostWin.postMessage({ type: "xochi:peer", ...request }, HOST);
  });
}

function capture(overrides: Record<string, unknown> = {}) {
  return {
    platform: "wise",
    requestId: "req-1",
    expiresAt: Date.now() + 60_000,
    metadata: [
      {
        hidden: false,
        amount: "25.10",
        currency: "USD",
        recipient: "maker",
        date: new Date().toISOString(),
        originalIndex: 0,
        paymentId: "private-payment-id",
        params: { selection: "abc" },
      },
    ],
    buyerTeeCapture: { encryptedSessionMaterial: "ciphertext", params: [{ selection: "abc" }] },
    sarCredentialCapture: { credentialBundle: { secret: "seller" }, offchainId: "x" },
    ...overrides,
  };
}

describe("Peer extension bridge", () => {
  it("relays the extension's state, version, connect and one capture to a first-party frame", async () => {
    const extension = new TestExtension();
    const { connection } = mount({ peerExtension: extension });
    await settled(connection);
    const peer = connection.peerExtension();
    expect(peer).not.toBeNull();
    await expect(peer!.getState()).resolves.toBe("ready");
    await expect(peer!.getVersion()).resolves.toBe("0.7.6");
    await expect(peer!.requestConnection()).resolves.toBe(true);

    const seen: PeerMetadata[] = [];
    const stop = peer!.onMetadataMessage((message) => seen.push(message));
    peer!.authenticate(AUTH);
    await peer!.getState(); // FIFO: the watch and authenticate have landed.
    expect(extension.authenticated).toEqual([AUTH]);
    extension.deliver(capture());
    await peer!.getState();
    expect(seen).toHaveLength(1);
    // Only the fields Buy reads cross: no seller credential, no extra row keys.
    expect(seen[0]).toEqual({
      platform: "wise",
      requestId: "req-1",
      expiresAt: expect.any(Number),
      metadata: [
        {
          hidden: false,
          originalIndex: 0,
          amount: "25.10",
          currency: "USD",
          recipient: "maker",
          date: expect.any(String),
          params: { selection: "abc" },
        },
      ],
      buyerTeeCapture: { encryptedSessionMaterial: "ciphertext", params: [{ selection: "abc" }] },
    });
    expect(JSON.stringify(seen)).not.toContain("seller");
    expect(JSON.stringify(seen)).not.toContain("private-payment-id");

    // Provider error text never crosses.
    extension.deliver(capture({ requestId: "req-2", errorMessage: "user@example.com failed" }));
    await peer!.getState();
    expect(seen[1].errorMessage).toBe("error");

    stop();
    await peer!.getState();
    expect(extension.callbacks.size).toBe(0);
  });

  it("keeps each row's place in the app's history and its state, without the hidden rows", async () => {
    const extension = new TestExtension();
    const { connection } = mount({ peerExtension: extension });
    await settled(connection);
    const peer = connection.peerExtension()!;
    const seen: PeerMetadata[] = [];
    peer.onMetadataMessage((message) => seen.push(message));
    peer.authenticate(AUTH);
    await peer.getState();
    // Revolut hides a row missing a payee (a card payment) and proves a
    // payment by its index in the whole list: the visible row is still 1.
    extension.deliver(
      capture({
        metadata: [
          { hidden: true, originalIndex: 0, amount: "-1200", currency: "USD", state: "COMPLETED" },
          {
            hidden: false,
            originalIndex: 1,
            amount: "-310",
            currency: "USD",
            recipient: "maker",
            state: "COMPLETED",
            params: {},
          },
        ],
      }),
    );
    await peer.getState();
    expect(seen[0].metadata).toEqual([
      {
        hidden: false,
        originalIndex: 1,
        amount: "-310",
        currency: "USD",
        recipient: "maker",
        state: "COMPLETED",
        params: {},
      },
    ]);
  });

  it("passes an extension error that names no request, and refuses a bad index", async () => {
    const extension = new TestExtension();
    const { connection } = mount({ peerExtension: extension });
    await settled(connection);
    const peer = connection.peerExtension()!;
    const seen: PeerMetadata[] = [];
    peer.onMetadataMessage((message) => seen.push(message));
    peer.authenticate(AUTH);
    await peer.getState();
    // What PeerAuth sends when it cannot start a capture: no request, no rows.
    extension.deliver({
      platform: "wise",
      requestId: "",
      expiresAt: Date.now(),
      metadata: [],
      errorMessage: "Another Peer request is in progress.",
    });
    // A result with no request and no error, or a broken index, is dropped.
    extension.deliver(capture({ requestId: "" }));
    for (const originalIndex of [-1, 1.5, "1"])
      extension.deliver(
        capture({ requestId: "req-bad", metadata: [{ hidden: false, originalIndex }] }),
      );
    await peer.getState();
    expect(seen).toEqual([
      {
        platform: "wise",
        requestId: "",
        expiresAt: expect.any(Number),
        errorMessage: "error",
        metadata: [],
      },
    ]);
  });

  it("forwards no capture result before authenticate or for another platform", async () => {
    const extension = new TestExtension();
    const { connection } = mount({ peerExtension: extension });
    await settled(connection);
    const peer = connection.peerExtension()!;
    const seen: PeerMetadata[] = [];
    peer.onMetadataMessage((message) => seen.push(message));
    await peer.getState();
    extension.deliver(capture());
    await peer.getState();
    expect(seen).toEqual([]);
    peer.authenticate(AUTH);
    await peer.getState();
    extension.deliver(capture({ platform: "venmo" }));
    await peer.getState();
    expect(seen).toEqual([]);
  });

  it("is not used by a frame that does not trust the host origin", async () => {
    const extension = new TestExtension();
    const { connection } = mount({ peerExtension: extension }, { accepts: () => false });
    await settled(connection);
    expect(connection.peerExtension()).toBeNull();
  });

  it("is absent when the host did not opt in", async () => {
    const { connection } = mount();
    await settled(connection);
    expect(connection.peerExtension()).toBeNull();
  });

  it("refuses an unknown method without touching the extension", async () => {
    const extension = new TestExtension();
    const { connection, frameWin, hostWin } = mount({ peerExtension: extension });
    await settled(connection);
    for (const method of ["openInstallPage", "checkConnectionStatus", "__proto__", "eval"]) {
      const answer = await rawPeer(frameWin, hostWin, { id: 900, handshakeId: 1, method });
      expect(answer).toMatchObject({ error: { code: RPC_ERROR.unsupportedMethod } });
    }
    expect(extension.calls).toEqual([]);
  });

  it("refuses an authenticate outside the fixed shape", async () => {
    const extension = new TestExtension();
    const { connection, frameWin, hostWin } = mount({ peerExtension: extension });
    await settled(connection);
    const bad = [
      { ...AUTH, attestationServiceUrl: "https://evil.example" },
      { ...AUTH, captureMode: "sellerCredential" },
      { ...AUTH, actionType: "transfer_venmo" },
      { ...AUTH, actionType: "register_revolut" },
      { ...AUTH, platform: "zelle", actionType: "register_zelle" },
      { ...AUTH, platform: "unknown", actionType: "register_unknown" },
      { ...AUTH, platform: "unknown", actionType: undefined },
      { ...AUTH, callerAddress: "nope" },
      { ...AUTH, extra: true },
    ];
    let id = 910;
    for (const params of bad) {
      const answer = await rawPeer(frameWin, hostWin, {
        id: id++,
        handshakeId: 1,
        method: "authenticate",
        params,
      });
      expect(answer).toMatchObject({ error: { code: RPC_ERROR.invalidParams } });
    }
    // A read takes no params.
    const answer = await rawPeer(frameWin, hostWin, {
      id: id++,
      handshakeId: 1,
      method: "getState",
      params: { x: 1 },
    });
    expect(answer).toMatchObject({ error: { code: RPC_ERROR.invalidParams } });
    expect(extension.authenticated).toEqual([]);
  });

  it("ignores calls from another origin or a stale handshake", async () => {
    const extension = new TestExtension();
    const { connection, frameWin, hostWin } = mount(
      { peerExtension: extension },
      { frameOrigin: "https://evil.example" },
    );
    // The host never answers a frame on the wrong origin, so no handshake either.
    expect(await rawPeer(frameWin, hostWin, { id: 1, handshakeId: 1, method: "getState" })).toBe(
      "silent",
    );
    expect(extension.calls).toEqual([]);
    expect(connection.peerExtension()).toBeNull();

    const good = mount({ peerExtension: extension });
    await settled(good.connection);
    expect(
      await rawPeer(good.frameWin, good.hostWin, { id: 2, handshakeId: 99, method: "getState" }),
    ).toBe("silent");
    expect(extension.calls).toEqual([]);
  });

  it("waits briefly for a late extension before reading its state", async () => {
    const extension = new TestExtension();
    extension.available = false;
    const { connection, hostWin } = mount({ peerExtension: extension });
    await settled(connection);
    const state = connection.peerExtension()!.getState();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(extension.calls).toEqual([]);
    extension.available = true;
    hostWin.dispatchEvent(new Event("peer#initialized"));
    await expect(state).resolves.toBe("ready");
  });

  it("loads a lazy extension on the frame's first call, and retries a failed load", async () => {
    const extension = new TestExtension();
    let loads = 0;
    const { connection } = mount({
      peerExtension: () => {
        loads++;
        return loads === 1 ? Promise.reject(new Error("chunk failed")) : Promise.resolve(extension);
      },
    });
    await settled(connection);
    expect(loads).toBe(0);
    const peer = connection.peerExtension()!;
    await expect(peer.getState()).rejects.toMatchObject({ code: RPC_ERROR.internal });
    await expect(peer.getState()).resolves.toBe("ready");
    await expect(peer.getVersion()).resolves.toBe("0.7.6");
    expect(loads).toBe(2);
  });

  it.each(["wise", "revolut"])(
    "allows %s enrollment the extension's 15 minutes",
    async (platform) => {
      const extension = new TestExtension();
      const { connection } = mount({ peerExtension: extension });
      await settled(connection);
      const peer = connection.peerExtension()!;
      const seen: PeerMetadata[] = [];
      const stop = peer.onMetadataMessage((message) => seen.push(message));
      const request = { ...AUTH, platform, actionType: `register_${platform}` };
      const opened = Date.now();
      const now = vi.spyOn(Date, "now").mockReturnValue(opened);
      restore.push(() => now.mockRestore());
      peer.authenticate(request);
      await peer.getState();
      expect(extension.authenticated).toEqual([request]);
      expect(PEER_ENROLL_CAPTURE_WINDOW_MS).toBe(900_000);
      now.mockReturnValue(opened + PEER_ENROLL_CAPTURE_WINDOW_MS);
      extension.deliver(capture({ platform, metadata: [] }));
      await peer.getState();
      expect(seen).toHaveLength(1);
      now.mockReturnValue(opened + PEER_ENROLL_CAPTURE_WINDOW_MS + 1);
      extension.deliver(capture({ platform, metadata: [] }));
      await peer.getState();
      expect(seen).toHaveLength(1);
      stop();
    },
  );

  it("closes the capture window after PEER_CAPTURE_WINDOW_MS, and on unwatch", async () => {
    const extension = new TestExtension();
    const { connection } = mount({ peerExtension: extension });
    await settled(connection);
    const peer = connection.peerExtension()!;
    const seen: PeerMetadata[] = [];
    let stop = peer.onMetadataMessage((message) => seen.push(message));
    peer.authenticate(AUTH);
    await peer.getState();
    const opened = Date.now();
    const now = vi.spyOn(Date, "now").mockReturnValue(opened + PEER_CAPTURE_WINDOW_MS + 1);
    extension.deliver(capture());
    await peer.getState();
    expect(seen).toEqual([]);
    // An expired window no longer blocks the next capture.
    peer.authenticate(AUTH);
    await peer.getState();
    expect(extension.authenticated).toHaveLength(2);
    now.mockRestore();

    // Unwatching closes the capture: a new watch sees nothing until authenticate.
    stop();
    await peer.getState();
    stop = peer.onMetadataMessage((message) => seen.push(message));
    await peer.getState();
    extension.deliver(capture());
    await peer.getState();
    expect(seen).toEqual([]);
    stop();
  });

  it("keeps one capture open at a time", async () => {
    const extension = new TestExtension();
    const { connection, frameWin, hostWin } = mount({ peerExtension: extension });
    await settled(connection);
    const call = (id: number) =>
      rawPeer(frameWin, hostWin, { id, handshakeId: 1, method: "authenticate", params: AUTH });
    expect(await call(500)).toMatchObject({ result: null });
    expect(await call(501)).toMatchObject({ error: { code: RPC_ERROR.limitExceeded } });
    expect(extension.authenticated).toHaveLength(1);
  });

  it("tells the watchers when the host cannot open a capture", async () => {
    const extension = new TestExtension();
    extension.authenticate = () => {
      throw new Error("extension gone");
    };
    const { connection } = mount({ peerExtension: extension });
    await settled(connection);
    const peer = connection.peerExtension()!;
    const seen: PeerMetadata[] = [];
    peer.onMetadataMessage((message) => seen.push(message));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    restore.push(() => warn.mockRestore());
    peer.authenticate(AUTH);
    await peer.getState();
    await peer.getState();
    expect(seen).toEqual([
      {
        platform: "wise",
        requestId: "",
        expiresAt: expect.any(Number),
        errorMessage: "error",
        metadata: [],
      },
    ]);
    expect(warn).toHaveBeenCalledWith(
      "[xochi-widget-lib] Peer authenticate failed",
      expect.any(String),
    );
  });

  it("leaves an open capture's watchers alone when a second one is refused", async () => {
    const extension = new TestExtension();
    const { connection } = mount({ peerExtension: extension });
    await settled(connection);
    const peer = connection.peerExtension()!;
    const seen: PeerMetadata[] = [];
    peer.onMetadataMessage((message) => seen.push(message));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    restore.push(() => warn.mockRestore());
    peer.authenticate(AUTH);
    await peer.getState(); // The host accepted it: a capture is open.
    peer.authenticate(AUTH); // One capture at a time: the host refuses this one.
    await peer.getState();
    expect(extension.authenticated).toHaveLength(1);
    expect(seen).toEqual([]);
    // The open capture's own result still arrives.
    extension.deliver(capture());
    await peer.getState();
    expect(seen).toHaveLength(1);
  });

  it("caps the calls in flight and ignores a repeated id", async () => {
    const extension = new TestExtension();
    extension.getState = () => {
      extension.calls.push("getState");
      return new Promise<string>(() => {});
    };
    const { connection, frameWin, hostWin } = mount({ peerExtension: extension });
    await settled(connection);
    const hung = Array.from({ length: MAX_PEER_IN_FLIGHT }, (_, i) =>
      rawPeer(frameWin, hostWin, { id: 600 + i, handshakeId: 1, method: "getState" }),
    );
    // A repeated id is not run again.
    expect(await rawPeer(frameWin, hostWin, { id: 600, handshakeId: 1, method: "getState" })).toBe(
      "silent",
    );
    expect(
      await rawPeer(frameWin, hostWin, { id: 700, handshakeId: 1, method: "getState" }),
    ).toMatchObject({ error: { code: RPC_ERROR.limitExceeded } });
    expect(extension.calls).toHaveLength(MAX_PEER_IN_FLIGHT);
    expect(await Promise.all(hung)).toEqual(Array(MAX_PEER_IN_FLIGHT).fill("silent"));
  });

  it("bounds a connect prompt that never settles", async () => {
    const extension = new TestExtension();
    extension.requestConnection = () => {
      extension.calls.push("requestConnection");
      return new Promise<boolean>(() => {});
    };
    const { connection } = mount({ peerExtension: extension });
    await settled(connection);
    // The host's own window (the container's document view) runs the timer.
    const hostWin = document.defaultView!;
    const timers: (() => void)[] = [];
    const setTimer = hostWin.setTimeout.bind(hostWin);
    vi.spyOn(hostWin, "setTimeout").mockImplementation(((handler: () => void, ms?: number) => {
      if (ms === 180_000) {
        timers.push(handler);
        return 0;
      }
      return setTimer(handler, ms);
    }) as typeof hostWin.setTimeout);
    const peer = connection.peerExtension()!;
    const first = peer.requestConnection();
    await peer.getVersion();
    // A second prompt while one is open is refused, not stacked.
    await expect(peer.requestConnection()).resolves.toBe(false);
    expect(timers).toHaveLength(1);
    timers.forEach((fire) => fire());
    await expect(first).resolves.toBe(false);
    // The hung prompt no longer wedges the next connect.
    // Still hung at teardown, where the frame rejects it: handled here.
    peer.requestConnection().catch(() => {});
    await peer.getVersion();
    expect(extension.calls.filter((c) => c === "requestConnection")).toHaveLength(2);
  });

  it("stops the host's watch when the frame reloads", async () => {
    const extension = new TestExtension();
    const { connection, frameWin } = mount({ peerExtension: extension });
    await settled(connection);
    const peer = connection.peerExtension()!;
    peer.onMetadataMessage(() => {});
    await peer.getState();
    expect(extension.callbacks.size).toBe(1);
    frameWin.parent.postMessage({ type: "xochi:ready", protocolVersion: 1 }, HOST);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(extension.callbacks.size).toBe(0);
  });

  it("drops a capture result from the wrong window, origin, handshake, shape or size", async () => {
    const extension = new TestExtension();
    const { connection, frameWin, hostWin } = mount({ peerExtension: extension });
    await settled(connection);
    const peer = connection.peerExtension()!;
    const seen: PeerMetadata[] = [];
    peer.onMetadataMessage((message) => seen.push(message));
    await peer.getState();
    const other = document.body.appendChild(document.createElement("iframe")).contentWindow!;
    const spoof = (data: unknown, origin = HOST, source: Window = hostWin) =>
      frameWin.dispatchEvent(new MessageEvent("message", { data, origin, source }));
    const good = { type: "xochi:peer:metadata", handshakeId: 1, message: capture() };
    spoof(good, HOST, other);
    spoof(good, "https://evil.example");
    spoof({ ...good, handshakeId: 2 });
    spoof({ ...good, extra: true });
    spoof({ ...good, message: { ...capture(), metadata: "rows" } });
    const big = capture({ requestId: "big" });
    big.buyerTeeCapture.encryptedSessionMaterial = "x".repeat(MAX_PEER_METADATA_LENGTH);
    spoof({ ...good, message: big });
    expect(seen).toEqual([]);
    // The same message from the host itself is read: the checks above were the reason.
    spoof(good);
    expect(seen).toHaveLength(1);
  });

  it("rejects a host constructor argument that is not an object", () => {
    const container = document.createElement("div");
    document.body.append(container);
    expect(() =>
      createXochiWidget(container, {
        params: {},
        peerExtension: "window.peer" as unknown as PeerExtensionHost,
      }),
    ).toThrow(TypeError);
  });
});
