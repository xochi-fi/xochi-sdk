/**
 * The frame side, `connectToHost`, driven in a scripted window: the frame's
 * `parent` records every `postMessage` as its JSON text and `targetOrigin`, and
 * the host's messages are delivered straight to the frame's listener with the
 * origin and source a browser would stamp on them.
 *
 * `frame.wire.json` was recorded from the widget app's own frame bridge
 * (xochi-widget `src/lib/hostBridge.ts` at 9b80e8d) under this same script, so
 * replaying it proves `connectToHost` puts the same bytes on the wire, to the
 * same origins, and settles the same requests the same way.
 *
 * Except three steps and their answers, which that bridge never sent: the
 * EIP-5792 methods (labels `get-capabilities`, `send-calls`,
 * `get-calls-status`, request ids 9 to 11) were written by hand in the
 * recorded shape when they joined the allowlist (#442), and the later steps'
 * ids moved up by 3. Their bytes follow from the same `xochi:rpc` encoding the
 * recorded requests pin.
 */

import { describe, expect, it, vi } from "vitest";
import {
  HostRpcError,
  EMBED_THEMES,
  MAX_ERROR_MESSAGE_LENGTH,
  MAX_FRAME_HEIGHT,
  MAX_MESSAGE_LENGTH,
  MAX_PENDING_RPC,
  RPC_ERROR,
  TRADE_REF_PATTERN,
  connectToHost,
  mintTradeRef,
  type HostConnection,
  type HostConnectionOptions,
  type XochiWidgetEvent,
  type EmbedTheme,
} from "./index.js";
import wire from "./frame.wire.json";

const HOST = "https://host.example";
const TRADE_REF = `tr_${"a".repeat(32)}`;

interface Posted {
  targetOrigin: string;
  message: string;
}

/** A frame window whose parent records what the frame posts. */
class ScriptedFrame {
  posted: Posted[] = [];
  readonly parent = {
    postMessage: (message: unknown, targetOrigin: string) => {
      this.posted.push({ targetOrigin, message: JSON.stringify(message) });
    },
  };
  /** Another window: a sibling frame, a popup. */
  readonly stranger = {};
  private readonly listeners = new Set<(event: MessageEvent) => void>();
  readonly window = {
    parent: this.parent,
    addEventListener: (type: string, listener: (event: MessageEvent) => void) => {
      if (type === "message") this.listeners.add(listener);
    },
    removeEventListener: (type: string, listener: (event: MessageEvent) => void) => {
      if (type === "message") this.listeners.delete(listener);
    },
  } as unknown as Window;

  /** A message arriving at the frame, `from` the parent unless said otherwise. */
  receive(data: unknown, origin = HOST, source: object = this.parent): void {
    const event = { data, origin, source } as unknown as MessageEvent;
    for (const listener of [...this.listeners]) listener(event);
  }

  take(): Posted[] {
    return this.posted.splice(0);
  }
}

function connect(options: Omit<HostConnectionOptions, "window"> = {}) {
  const frame = new ScriptedFrame();
  const connection = connectToHost({ window: frame.window, ...options });
  if (connection === null) throw new Error("connectToHost returned null in a framed window");
  return { frame, connection };
}

/** Attach the host's wallet: the host's answer to `xochi:ready`. */
function attach(frame: ScriptedFrame, autoConnect = false): void {
  frame.receive({ type: "xochi:provider", available: true, autoConnect });
}

function describeError(e: unknown): unknown {
  const err = e as { name?: unknown; code?: unknown; message?: unknown; data?: unknown };
  return {
    error: e instanceof Error,
    name: err.name,
    code: err.code,
    message: err.message,
    ...(e !== null && typeof e === "object" && "data" in e ? { data: err.data } : {}),
  };
}

/**
 * The settled outcome of a request, once the frame has resolved or rejected
 * it. The frame settles synchronously while handling a message, so the
 * callbacks are queued before this await resumes.
 */
async function outcome(request: Promise<unknown>): Promise<unknown> {
  return request.then(
    (value) => ({ value }),
    (e: unknown) => ({ reason: describeError(e) }),
  );
}

type Step = (typeof wire)[number];

describe("the wire", () => {
  it("matches what the widget's own frame bridge sends, byte for byte", async () => {
    const frame = new ScriptedFrame();
    let connection: HostConnection | null = null;
    let observed: unknown[] = [];
    for (const step of wire as Step[]) {
      const s = step as Step & Record<string, unknown>;
      switch (s.do) {
        case "connect":
          connection = connectToHost({ window: frame.window });
          for (const name of ["accountsChanged", "chainChanged", "disconnect"]) {
            connection!.provider.on(name, (arg) =>
              observed.push({
                providerEvent: name,
                arg: name === "disconnect" ? describeError(arg) : arg,
              }),
            );
          }
          connection!.onAvailability((available) => observed.push({ availability: available }));
          break;
        case "resize":
          connection!.resize(s.height as number);
          break;
        case "emit":
          connection!.emit(s.event as XochiWidgetEvent);
          break;
        case "request": {
          const args =
            "params" in s
              ? { method: s.method as string, params: s.params as unknown[] }
              : { method: s.method as string };
          const label = s.label;
          connection!.provider.request(args).then(
            (value) => observed.push({ settled: label, value }),
            (e: unknown) => observed.push({ settled: label, reason: describeError(e) }),
          );
          break;
        }
        case "host":
          frame.receive(
            s.data,
            (s.origin as string | undefined) ?? HOST,
            s.source === "stranger" ? frame.stranger : frame.parent,
          );
          break;
        case "destroy":
          connection!.destroy();
          break;
      }
      // Requests settle synchronously within the step; their callbacks were
      // queued before this continuation.
      await Promise.resolve();
      expect({ step: s, posted: frame.take(), observed }).toEqual({
        step: s,
        posted: s.expect.posted,
        observed: s.expect.observed,
      });
      expect(connection!.available()).toBe(s.expect.available);
      expect(connection!.autoConnect()).toBe(s.expect.autoConnect);
      expect(connection!.walletUi()).toBe("widget");
      observed = [];
    }
  });
});

describe("connectToHost", () => {
  it("is null in a window nobody framed", () => {
    expect(connectToHost({ window })).toBeNull();
    const top = { parent: undefined } as unknown as Window;
    expect(connectToHost({ window: top })).toBeNull();
  });

  it("refuses a hostOrigin that is not a secure origin", () => {
    const frame = new ScriptedFrame();
    for (const hostOrigin of ["http://host.example", "https://host.example/path", "nope"]) {
      expect(() => connectToHost({ window: frame.window, hostOrigin })).toThrow(TypeError);
    }
    expect(frame.posted).toEqual([]);
  });

  it("with hostOrigin, says ready to that origin only and lets nothing else pin", () => {
    const { frame, connection } = connect({ hostOrigin: `${HOST}/` });
    expect(frame.take()).toEqual([
      { targetOrigin: HOST, message: '{"type":"xochi:ready","protocolVersion":1}' },
    ]);
    frame.receive({ type: "xochi:provider", available: true }, "https://evil.example");
    expect(connection.available()).toBe(false);
    connection.resize(500);
    attach(frame);
    expect(connection.available()).toBe(true);
    expect(frame.take()).toEqual([
      { targetOrigin: HOST, message: '{"type":"xochi:resize","height":500}' },
    ]);
  });

  it("never pins an opaque origin, which no targetOrigin can name", () => {
    const { frame, connection } = connect();
    frame.receive({ type: "xochi:provider", available: true }, "null");
    expect(connection.available()).toBe(false);
    attach(frame);
    expect(connection.available()).toBe(true);
  });

  it("defaults ownership for an older host and ignores malformed ownership", () => {
    const { frame, connection } = connect();
    expect(connection.walletUi()).toBe("widget");
    frame.receive({ type: "xochi:provider", available: true, walletUi: "other" });
    expect(connection.available()).toBe(false);
    expect(connection.walletUi()).toBe("widget");
    attach(frame);
    expect(connection.available()).toBe(true);
    expect(connection.walletUi()).toBe("widget");
  });

  it("accepts an older v1 host without a hint and keeps the original acknowledgement", () => {
    const { frame, connection } = connect();
    frame.take();
    const provider = {
      type: "xochi:provider",
      protocolVersion: 1,
      handshakeId: 1,
      walletUi: "host",
      available: true,
      autoConnect: true,
    };
    frame.receive(provider);
    expect(connection.available()).toBe(true);
    expect(connection.mobileMetaMask?.()).toBe(false);
    expect(JSON.parse(frame.take()[0]!.message)).toEqual({
      type: "xochi:provider:ack",
      protocolVersion: 1,
      handshakeId: 1,
      walletUi: "host",
    });
    frame.receive({ ...provider, mobileMetaMask: true });
    expect(connection.mobileMetaMask?.()).toBe(true);
    frame.receive(provider);
    expect(connection.mobileMetaMask?.()).toBe(false);
  });

  it("reports the pinned host's protocol: pending, then legacy or current", () => {
    const legacy = connect();
    const seen: string[] = [];
    legacy.connection.onHostProtocol((p) => seen.push(p));
    expect(legacy.connection.hostProtocol()).toBe("pending");
    // Malformed answers pin nothing.
    legacy.frame.receive({ type: "xochi:provider", protocolVersion: 99, available: true });
    expect(legacy.connection.hostProtocol()).toBe("pending");
    attach(legacy.frame);
    expect(legacy.connection.hostProtocol()).toBe("legacy");
    expect(seen).toEqual(["legacy"]);

    const current = connect();
    current.frame.receive({
      type: "xochi:provider",
      protocolVersion: 1,
      handshakeId: 1,
      available: false,
      autoConnect: false,
      walletUi: "widget",
    });
    expect(current.connection.hostProtocol()).toBe("current");
    // A later legacy-shaped message from the pinned host cannot downgrade it.
    attach(current.frame);
    expect(current.connection.hostProtocol()).toBe("current");
  });

  it("acknowledges versioned ownership before notifying availability observers", () => {
    const { frame, connection } = connect();
    frame.take();
    let acknowledgedBeforeObserver = false;
    connection.onAvailability(() => {
      acknowledgedBeforeObserver = frame
        .take()
        .some(
          ({ message }) =>
            message ===
            '{"type":"xochi:provider:ack","protocolVersion":1,"handshakeId":7,"walletUi":"host"}',
        );
    });
    frame.receive({
      type: "xochi:provider",
      protocolVersion: 1,
      handshakeId: 7,
      available: true,
      autoConnect: false,
      walletUi: "host",
    });

    expect(connection.available()).toBe(true);
    expect(connection.walletUi()).toBe("host");
    expect(acknowledgedBeforeObserver).toBe(true);
    expect(frame.take()).toEqual([]);
  });

  it.each([true, false])(
    "drains early trade events before reentrant observers (versioned: %s)",
    (versioned) => {
      const { frame, connection } = connect();
      frame.take();
      connection.emit({ name: "trade:started", tradeRef: TRADE_REF });
      connection.emit({ name: "trade:quoted", tradeRef: TRADE_REF });
      connection.onHostProtocol(() => {
        expect(connection.available()).toBe(true);
        expect(connection.walletUi()).toBe("host");
        connection.emit({ name: "trade:submitted", tradeRef: TRADE_REF });
      });
      connection.onAvailability(() =>
        connection.emit({ name: "trade:completed", tradeRef: TRADE_REF }),
      );
      connection.onWalletUi(() => connection.requestConnect());
      frame.receive({
        type: "xochi:provider",
        ...(versioned ? { protocolVersion: 1, handshakeId: 7 } : {}),
        available: true,
        walletUi: "host",
      });

      expect(
        frame.take().map(({ message }) => {
          const { type, event } = JSON.parse(message);
          return event?.name ?? type;
        }),
      ).toEqual([
        ...(versioned ? ["xochi:provider:ack"] : []),
        "trade:started",
        "trade:quoted",
        "trade:submitted",
        "trade:completed",
        "xochi:connect:request",
      ]);
    },
  );

  it("queues emissions from capability predicates behind the ACK and earlier events", () => {
    const { frame, connection } = connect({
      acceptsFailureEventsFrom: () => {
        connection.emit({ name: "trade:submitted", tradeRef: TRADE_REF });
        return true;
      },
      acceptsCantonPartyFrom: () => {
        connection.emit({ name: "trade:completed", tradeRef: TRADE_REF });
        return true;
      },
    });
    frame.take();
    connection.emit({ name: "trade:started", tradeRef: TRADE_REF });
    connection.emit({ name: "trade:quoted", tradeRef: TRADE_REF });
    const provider = {
      type: "xochi:provider",
      protocolVersion: 1,
      handshakeId: 7,
      available: true,
      walletUi: "host",
      failureEvents: true,
      cantonRecipients: true,
    };
    const names = () =>
      frame.take().map(({ message }) => {
        const { type, event } = JSON.parse(message);
        return event?.name ?? type;
      });

    frame.receive(provider);
    expect(names()).toEqual([
      "xochi:provider:ack",
      "trade:started",
      "trade:quoted",
      "trade:submitted",
      "trade:completed",
    ]);

    frame.receive({ ...provider, handshakeId: 8 });
    expect(names()).toEqual(["xochi:provider:ack", "trade:submitted", "trade:completed"]);
  });

  it("notifies ownership changes even while wallet availability stays false", () => {
    const { frame, connection } = connect();
    const seen: string[] = [];
    const stop = connection.onWalletUi((walletUi) => seen.push(walletUi));
    frame.receive({
      type: "xochi:provider",
      available: false,
      autoConnect: false,
      walletUi: "host",
    });
    expect(connection.available()).toBe(false);
    expect(connection.walletUi()).toBe("host");
    expect(seen).toEqual(["host"]);

    frame.receive({
      type: "xochi:provider",
      available: false,
      autoConnect: true,
      walletUi: "host",
    });
    frame.receive({
      type: "xochi:provider",
      available: false,
      walletUi: "invalid",
    });
    expect(seen).toEqual(["host"]);

    frame.receive({
      type: "xochi:provider",
      available: false,
      autoConnect: false,
      walletUi: "widget",
    });
    expect(seen).toEqual(["host", "widget"]);
    stop();
    frame.receive({
      type: "xochi:provider",
      available: false,
      autoConnect: false,
      walletUi: "host",
    });
    expect(seen).toEqual(["host", "widget"]);
  });

  it("queues one connect request until a host-owned handshake pins the origin", () => {
    const { frame, connection } = connect();
    expect(frame.take()).toEqual([
      { targetOrigin: "*", message: '{"type":"xochi:ready","protocolVersion":1}' },
    ]);
    connection.requestConnect();
    connection.requestConnect();
    expect(frame.take()).toEqual([]);
    frame.receive({
      type: "xochi:provider",
      available: false,
      autoConnect: false,
      walletUi: "host",
    });
    expect(connection.walletUi()).toBe("host");
    expect(frame.take()).toEqual([
      { targetOrigin: HOST, message: '{"type":"xochi:connect:request"}' },
    ]);

    connection.requestConnect();
    expect(frame.take()).toEqual([
      { targetOrigin: HOST, message: '{"type":"xochi:connect:request"}' },
    ]);
  });

  it("drops a queued connect request for widget-owned UI", () => {
    const { frame, connection } = connect();
    frame.take();
    connection.requestConnect();
    attach(frame);
    expect(frame.take()).toEqual([]);
    frame.receive({
      type: "xochi:provider",
      available: true,
      autoConnect: false,
      walletUi: "host",
    });
    expect(frame.take()).toEqual([]);
  });

  it("drops an oversized host message, but still answers the request it was for", async () => {
    const { frame, connection } = connect();
    frame.receive({ type: "xochi:provider", available: true, pad: "x".repeat(MAX_MESSAGE_LENGTH) });
    expect(connection.available()).toBe(false);
    attach(frame);
    const request = connection.provider.request({ method: "eth_chainId" });
    frame.receive({ type: "xochi:rpc:result", id: 1, result: "x".repeat(MAX_MESSAGE_LENGTH) });
    expect(await outcome(request)).toEqual({
      reason: {
        error: true,
        name: "ProviderRpcError",
        code: RPC_ERROR.internal,
        message: `The wallet's answer is not JSON or exceeds ${MAX_MESSAGE_LENGTH} characters`,
      },
    });
  });

  it("caps the host's error message and refuses a code that is not a safe integer", async () => {
    const { frame, connection } = connect();
    attach(frame);
    const long = connection.provider.request({ method: "eth_chainId" });
    const unsafe = connection.provider.request({ method: "eth_chainId" });
    frame.receive({
      type: "xochi:rpc:result",
      id: 1,
      error: { code: 4001, message: "x".repeat(MAX_ERROR_MESSAGE_LENGTH + 10) },
    });
    frame.receive({ type: "xochi:rpc:result", id: 2, error: { code: 2 ** 60, message: "big" } });
    const capped = (await outcome(long)) as { reason: { message: string } };
    expect(capped.reason.message).toHaveLength(MAX_ERROR_MESSAGE_LENGTH);
    expect(capped.reason.message.endsWith("…")).toBe(true);
    expect(await outcome(unsafe)).toMatchObject({ reason: { code: RPC_ERROR.internal } });
  });

  it("carries requests in a browser without Promise.withResolvers (ES2024)", async () => {
    const native = Object.getOwnPropertyDescriptor(Promise, "withResolvers");
    Reflect.deleteProperty(Promise, "withResolvers");
    try {
      expect("withResolvers" in Promise).toBe(false);
      const { frame, connection } = connect();
      attach(frame);
      const accounts = connection.provider.request({ method: "eth_accounts" });
      const rejected = connection.provider.request({ method: "personal_sign", params: [] });
      frame.receive({ type: "xochi:rpc:result", id: 1, result: ["0xabc"] });
      frame.receive({
        type: "xochi:rpc:result",
        id: 2,
        error: { code: 4001, message: "User rejected" },
      });
      await expect(accounts).resolves.toEqual(["0xabc"]);
      await expect(rejected).rejects.toMatchObject({ code: 4001, message: "User rejected" });
    } finally {
      if (native) Object.defineProperty(Promise, "withResolvers", native);
    }
  });
});

describe("host viewport", () => {
  it("only accepts bounded insets from the current host handshake and replays them", () => {
    const { frame, connection } = connect({ hostOrigin: HOST });
    const seen = vi.fn();
    const stop = connection.onViewport(seen);
    const viewport = { type: "xochi:viewport", handshakeId: 1, top: 44, bottom: 80 };

    frame.receive(viewport);
    frame.receive({
      type: "xochi:provider",
      protocolVersion: 1,
      handshakeId: 1,
      walletUi: "widget",
      available: true,
    });
    frame.receive(viewport, "https://evil.example");
    frame.receive(viewport, HOST, frame.stranger);
    frame.receive({ ...viewport, handshakeId: 0 });
    frame.receive({ ...viewport, top: -1 });
    frame.receive({ ...viewport, bottom: MAX_FRAME_HEIGHT });
    expect(seen).not.toHaveBeenCalled();

    frame.receive(viewport);
    expect(seen).toHaveBeenCalledExactlyOnceWith({ top: 44, bottom: 80 });
    const late = vi.fn();
    connection.onViewport(late);
    expect(late).toHaveBeenCalledExactlyOnceWith({ top: 44, bottom: 80 });
    stop();
    frame.receive({ ...viewport, bottom: 90 });
    expect(seen).toHaveBeenCalledTimes(1);
    expect(late).toHaveBeenLastCalledWith({ top: 44, bottom: 90 });
  });
});

describe("viewport room", () => {
  const provider = (viewportRoom: boolean) => ({
    type: "xochi:provider",
    protocolVersion: 1,
    handshakeId: 1,
    walletUi: "widget",
    available: true,
    ...(viewportRoom ? { viewportRoom: true } : {}),
  });
  const viewport = { type: "xochi:viewport", handshakeId: 1, top: 0, bottom: 0 };
  const ack = (frame: ScriptedFrame): Record<string, unknown> =>
    JSON.parse(
      frame.posted.find((post) => post.message.includes("xochi:provider:ack"))?.message ?? "{}",
    ) as Record<string, unknown>;

  it("acknowledges room only when both sides opt in, and then reads it", () => {
    const { frame, connection } = connect({ hostOrigin: HOST, viewportRoom: true });
    const seen = vi.fn();
    connection.onViewport(seen);
    frame.receive(provider(true));
    expect(ack(frame)).toMatchObject({ type: "xochi:provider:ack", viewportRoom: true });
    frame.receive({ ...viewport, room: -1 });
    frame.receive({ ...viewport, room: MAX_FRAME_HEIGHT + 1 });
    frame.receive({ ...viewport, room: "170" });
    expect(seen).not.toHaveBeenCalled();
    frame.receive({ ...viewport, room: 170 });
    expect(seen).toHaveBeenLastCalledWith({ top: 0, bottom: 0, room: 170 });
    frame.receive(viewport);
    expect(seen).toHaveBeenLastCalledWith({ top: 0, bottom: 0 });
  });

  it("ignores room it did not negotiate, as a frame before it would", () => {
    for (const [option, offered] of [
      [false, true],
      [true, false],
    ] as const) {
      const { frame, connection } = connect({ hostOrigin: HOST, viewportRoom: option });
      const seen = vi.fn();
      connection.onViewport(seen);
      frame.receive(provider(offered));
      expect(ack(frame)).toMatchObject({ type: "xochi:provider:ack" });
      expect(ack(frame)).not.toHaveProperty("viewportRoom");
      frame.receive({ ...viewport, room: 170 });
      expect(seen).not.toHaveBeenCalled();
      frame.receive(viewport);
      expect(seen).toHaveBeenCalledExactlyOnceWith({ top: 0, bottom: 0 });
    }
  });
});

describe("runtime preferences", () => {
  const FR = { country: "FR", locale: "en-US", currency: "EUR" };

  it("accepts only complete listed preferences from the pinned parent after its handshake", () => {
    const { frame, connection } = connect({ hostOrigin: HOST });
    const seen = vi.fn();
    connection.onPreferences(seen);
    frame.receive({ type: "xochi:preferences", preferences: FR });
    expect(connection.preferences()).toBeNull();
    attach(frame);
    frame.receive({ type: "xochi:preferences", preferences: FR }, "https://evil.example");
    for (const malformed of [
      { type: "xochi:preferences" },
      { type: "xochi:preferences", preferences: null },
      { type: "xochi:preferences", preferences: { ...FR, country: "KP" } },
      { type: "xochi:preferences", preferences: { ...FR, locale: "zh-Hant" } },
      { type: "xochi:preferences", preferences: { ...FR, currency: "SEK" } },
      { type: "xochi:preferences", preferences: { ...FR, extra: 1 } },
      { type: "xochi:preferences", preferences: FR, extra: true },
    ]) {
      frame.receive(malformed);
    }
    expect(connection.preferences()).toBeNull();
    expect(seen).not.toHaveBeenCalled();

    frame.receive({ type: "xochi:preferences", preferences: FR });
    frame.receive({ type: "xochi:preferences", preferences: { ...FR } });
    expect(connection.preferences()).toEqual(FR);
    frame.receive({ type: "xochi:preferences", preferences: { ...FR, locale: "zh" } });
    const GB = { country: "GB", locale: "en-GB", currency: "GBP" };
    frame.receive({ type: "xochi:preferences", preferences: GB });
    expect(connection.preferences()).toEqual(GB);
    expect(seen.mock.calls).toEqual([[FR], [{ ...FR, locale: "zh" }], [GB]]);
  });
});

describe("runtime themes", () => {
  it("accepts only exact valid themes from the pinned parent after its handshake", () => {
    const { frame, connection } = connect({ hostOrigin: HOST });
    const seen: EmbedTheme[] = [];
    connection.onTheme((theme) => seen.push(theme));
    expect(connection.theme()).toBeNull();
    frame.receive({ type: "xochi:theme", theme: "contrast" });
    expect(connection.theme()).toBeNull();
    attach(frame);
    expect(connection.theme()).toBeNull();

    frame.receive({ type: "xochi:theme", theme: "contrast" }, "https://evil.example");
    frame.receive({ type: "xochi:theme", theme: "contrast" }, HOST, frame.stranger);
    frame.receive({ type: "xochi:theme", theme: "contrast" }, HOST, null as never);
    for (const malformed of [
      null,
      "contrast",
      { type: "xochi:theme" },
      { type: "xochi:theme", theme: null },
      { type: "xochi:theme", theme: false },
      { type: "xochi:theme", theme: ["dim"] },
      { type: "xochi:theme", theme: "dark" },
      { type: "xochi:theme", theme: "DIM" },
      { type: "xochi:theme", theme: "dim", extra: true },
      { type: "xochi:theme", theme: "dim", pad: "x".repeat(MAX_MESSAGE_LENGTH) },
    ]) {
      frame.receive(malformed);
    }
    expect(connection.theme()).toBeNull();
    expect(seen).toEqual([]);

    for (const theme of EMBED_THEMES) {
      frame.receive({ type: "xochi:theme", theme });
      frame.receive({ type: "xochi:theme", theme });
      expect(connection.theme()).toBe(theme);
    }
    expect(seen).toEqual([...EMBED_THEMES]);
  });

  it("preserves the runtime theme across repeated provider handshakes", () => {
    const { frame, connection } = connect();
    attach(frame);
    const seen: EmbedTheme[] = [];
    connection.onTheme((theme) => seen.push(theme));
    frame.receive({ type: "xochi:theme", theme: "dim" });
    for (const handshakeId of [1, 2]) {
      frame.receive({
        type: "xochi:provider",
        protocolVersion: 1,
        handshakeId,
        available: true,
        autoConnect: false,
        walletUi: "widget",
      });
      frame.receive({ type: "xochi:theme", theme: "dim" });
    }
    expect(connection.theme()).toBe("dim");
    expect(seen).toEqual(["dim"]);
  });

  it("stops theme observers on unsubscribe and ignores messages after destroy", () => {
    const { frame, connection } = connect();
    attach(frame);
    const seen: EmbedTheme[] = [];
    const stop = connection.onTheme((theme) => seen.push(theme));
    frame.receive({ type: "xochi:theme", theme: "dim" });
    stop();
    stop();
    frame.receive({ type: "xochi:theme", theme: "light" });
    expect(connection.theme()).toBe("light");
    connection.onTheme((theme) => seen.push(theme));
    connection.destroy();
    connection.destroy();
    frame.receive({ type: "xochi:theme", theme: "contrast" });
    expect(connection.theme()).toBe("light");
    expect(seen).toEqual(["dim"]);
  });
});

describe("the frame's own refusals", () => {
  it("refuses a method off the allowlist with 4200, without asking the host", async () => {
    const { frame, connection } = connect();
    attach(frame);
    frame.take();
    for (const method of ["wallet_requestPermissions", "eth_sign", "x".repeat(100)]) {
      const error = await connection.provider.request({ method }).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(HostRpcError);
      expect(error).toMatchObject({
        code: RPC_ERROR.unsupportedMethod,
        message: `Unsupported method: ${method.length <= 64 ? method : `${method.slice(0, 63)}…`}`,
      });
    }
    expect(frame.take()).toEqual([]);
  });

  it("refuses params that are neither an array nor an object with -32602", async () => {
    const { frame, connection } = connect();
    attach(frame);
    frame.take();
    await expect(
      connection.provider.request({ method: "eth_chainId", params: "0x1" as never }),
    ).rejects.toMatchObject({
      code: RPC_ERROR.invalidParams,
      message: "params must be an array or an object",
    });
    expect(frame.take()).toEqual([]);
  });

  it("refuses an oversized request with -32600 and keeps its id unspent", async () => {
    const { frame, connection } = connect();
    attach(frame);
    frame.take();
    await expect(
      connection.provider.request({
        method: "personal_sign",
        params: ["x".repeat(MAX_MESSAGE_LENGTH), "0x0"],
      }),
    ).rejects.toMatchObject({
      code: RPC_ERROR.invalidRequest,
      message: `Request is not JSON or exceeds ${MAX_MESSAGE_LENGTH} characters`,
    });
    void connection.provider.request({ method: "eth_chainId" });
    expect(frame.take()).toEqual([
      { targetOrigin: HOST, message: '{"type":"xochi:rpc","id":1,"method":"eth_chainId"}' },
    ]);
  });

  it(`holds at most ${MAX_PENDING_RPC} requests in flight, refusing more with -32005`, async () => {
    const { frame, connection } = connect();
    attach(frame);
    const inFlight = Array.from({ length: MAX_PENDING_RPC }, () =>
      connection.provider.request({ method: "eth_chainId" }),
    );
    await expect(connection.provider.request({ method: "eth_chainId" })).rejects.toMatchObject({
      code: RPC_ERROR.limitExceeded,
      message: `More than ${MAX_PENDING_RPC} wallet requests in flight`,
    });
    frame.receive({ type: "xochi:rpc:result", id: 1, result: "0x1" });
    await expect(inFlight[0]).resolves.toBe("0x1");
    void connection.provider.request({ method: "eth_chainId" });
    expect(frame.take().at(-1)).toEqual({
      targetOrigin: HOST,
      message: `{"type":"xochi:rpc","id":${MAX_PENDING_RPC + 1},"method":"eth_chainId"}`,
    });
  });

  it("posts the request as plain JSON", () => {
    const { frame, connection } = connect();
    attach(frame);
    frame.take();
    void connection.provider.request({
      method: "eth_sendTransaction",
      params: [{ to: "0x0", value: undefined, data: "0x" }],
    });
    expect(frame.take()).toEqual([
      {
        targetOrigin: HOST,
        message:
          '{"type":"xochi:rpc","id":1,"method":"eth_sendTransaction","params":[{"to":"0x0","data":"0x"}]}',
      },
    ]);
  });

  it("refuses everything once destroyed, and posts nothing more", async () => {
    const { frame, connection } = connect();
    attach(frame);
    frame.take();
    let ownershipChanges = 0;
    connection.onWalletUi(() => ownershipChanges++);
    connection.destroy();
    connection.destroy();
    await expect(connection.provider.request({ method: "eth_chainId" })).rejects.toMatchObject({
      code: RPC_ERROR.disconnected,
      message: "the frame closed the bridge",
    });
    connection.resize(300);
    connection.emit({ name: "trade:completed", tradeRef: TRADE_REF });
    connection.requestConnect();
    frame.receive({
      type: "xochi:provider",
      available: false,
      walletUi: "host",
    });
    expect(ownershipChanges).toBe(0);
    expect(frame.take()).toEqual([]);
  });
});

describe("trade events", () => {
  it("throws for an event the host would drop", () => {
    const { connection } = connect();
    expect(() => connection.emit({ name: "trade:submitted", tradeRef: "xi_1" })).toThrow(TypeError);
    expect(() => connection.emit({ name: "trade:unknown", tradeRef: TRADE_REF } as never)).toThrow(
      TypeError,
    );
    expect(() =>
      connection.emit({ name: "trade:failed", tradeRef: TRADE_REF, error: 5 } as never),
    ).toThrow(TypeError);
  });

  it("queues swap stages until the handshake and sends only the reference", () => {
    const { frame, connection } = connect();
    frame.take();
    for (const name of ["trade:started", "trade:quoted", "trade:signed"] as const) {
      const event = {
        name,
        tradeRef: TRADE_REF,
        intentId: "xi_1",
        amount: "123",
        signature: "0x123",
      };
      connection.emit(event);
    }
    expect(frame.take()).toEqual([]);
    attach(frame);
    expect(frame.take()).toEqual(
      ["trade:started", "trade:quoted", "trade:signed"].map((name) => ({
        targetOrigin: HOST,
        message: JSON.stringify({ type: "xochi:event", event: { name, tradeRef: TRADE_REF } }),
      })),
    );
  });

  it("cuts a long failure reason to the cap, which the host would otherwise drop", () => {
    const { frame, connection } = connect();
    attach(frame);
    frame.take();
    connection.emit({
      name: "trade:failed",
      tradeRef: TRADE_REF,
      error: "x".repeat(MAX_ERROR_MESSAGE_LENGTH + 500),
    });
    const [posted] = frame.take();
    const error = `${"x".repeat(MAX_ERROR_MESSAGE_LENGTH - 1)}…`;
    expect(posted).toEqual({
      targetOrigin: HOST,
      message: JSON.stringify({
        type: "xochi:event",
        event: { name: "trade:failed", tradeRef: TRADE_REF, error },
      }),
    });
  });

  it("sends only the event's own fields", () => {
    const { frame, connection } = connect();
    attach(frame);
    frame.take();
    connection.emit({ name: "trade:completed", tradeRef: TRADE_REF, intentId: "xi_1" } as never);
    expect(frame.take()).toEqual([
      {
        targetOrigin: HOST,
        message: `{"type":"xochi:event","event":{"name":"trade:completed","tradeRef":"${TRADE_REF}"}}`,
      },
    ]);
  });

  it("queues at most 32 events before the handshake", () => {
    const { frame, connection } = connect();
    frame.take();
    for (let i = 0; i < 40; i++) connection.emit({ name: "trade:submitted", tradeRef: TRADE_REF });
    attach(frame);
    expect(frame.take()).toHaveLength(32);
  });

  it("mints a fresh reference in TRADE_REF_PATTERN every call", () => {
    const refs = new Set(Array.from({ length: 64 }, mintTradeRef));
    expect(refs.size).toBe(64);
    for (const ref of refs) expect(ref).toMatch(TRADE_REF_PATTERN);
  });
});

describe("onAutoConnect", () => {
  it("is off until the host says so, and off for anything but a literal true", () => {
    const { frame, connection } = connect();
    expect(connection.autoConnect()).toBe(false);
    frame.receive({ type: "xochi:provider", available: true, autoConnect: "true" });
    expect(connection.autoConnect()).toBe(false);
    // An older host that sends no `autoConnect` at all gets the default.
    frame.receive({ type: "xochi:provider", available: true });
    expect(connection.autoConnect()).toBe(false);
    attach(frame, true);
    expect(connection.autoConnect()).toBe(true);
  });

  it("is read before availability listeners run", () => {
    const { frame, connection } = connect();
    const seen: [boolean, boolean][] = [];
    connection.onAvailability((available) => seen.push([available, connection.autoConnect()]));
    attach(frame, true);
    expect(seen).toEqual([[true, true]]);
  });

  it("never connects in the default mode", () => {
    const { frame, connection } = connect();
    let connects = 0;
    connection.onAutoConnect(() => connects++);
    attach(frame);
    frame.receive({ type: "xochi:provider", available: false, autoConnect: false });
    attach(frame);
    expect(connects).toBe(0);
  });

  it("connects once when an opted-in host attaches its wallet, and again only on a re-attach", () => {
    const { frame, connection } = connect();
    let connects = 0;
    connection.onAutoConnect(() => connects++);
    expect(connects).toBe(0);
    attach(frame, true);
    expect(connects).toBe(1);
    // The host re-sends provider state (a provider swap): still the same
    // attachment, so a user who disconnected in the frame stays disconnected.
    attach(frame, true);
    expect(connects).toBe(1);
    frame.receive({ type: "xochi:provider", available: false, autoConnect: true });
    attach(frame, true);
    expect(connects).toBe(2);
  });

  it("connects at once when the opted-in host wallet is already attached", () => {
    const { frame, connection } = connect();
    attach(frame, true);
    let connects = 0;
    connection.onAutoConnect(() => connects++);
    expect(connects).toBe(1);
  });

  it("stops on unsubscribe", () => {
    const { frame, connection } = connect();
    let connects = 0;
    const stop = connection.onAutoConnect(() => connects++);
    stop();
    attach(frame, true);
    expect(connects).toBe(0);
  });
});

it("mints opaque ramp refs and validates and sanitizes queued ramp wire events", async () => {
  const { mintRampRef, RAMP_REF_PATTERN } = await import("./index.js");
  const rampRef = mintRampRef();
  expect(rampRef).toMatch(RAMP_REF_PATTERN);
  expect(mintRampRef()).not.toBe(rampRef);
  const { frame, connection } = connect();
  frame.take();
  const events: XochiWidgetEvent[] = [
    { name: "ramp:started", rampRef, direction: "offramp" },
    { name: "ramp:status", rampRef, peer: "in_doubt", xochi: "not_started" },
    { name: "ramp:recovery-required", rampRef, leg: "peer", code: "peer_in_doubt" },
    { name: "ramp:terminal", rampRef, peer: "refunded" },
  ];
  for (const event of events)
    connection.emit({ ...event, extra: "drop" } as unknown as XochiWidgetEvent);
  expect(frame.take()).toEqual([]);
  attach(frame);
  const wireEvents = frame
    .take()
    .map((p) => ({ ...p, data: JSON.parse(p.message) }))
    .filter((p) => p.data.type === "xochi:event");
  expect(wireEvents.map((p) => p.data.event)).toEqual(events);
  expect(wireEvents.every((p) => p.targetOrigin === HOST)).toBe(true);
  for (const event of [
    { ...events[0], rampRef: "invalid" },
    { ...events[0], direction: "swap" },
    { ...events[1], peer: "unknown" },
    { ...events[1], xochi: "unknown" },
    { ...events[2], code: "unknown" },
    { ...events[2], leg: "unknown" },
    { ...events[0], name: "ramp:unknown" },
  ])
    expect(() => connection.emit(event as XochiWidgetEvent)).toThrow(TypeError);
  connection.destroy();
});

it("accepts a Canton party exclusively from a pinned, opted-in host", () => {
  const { frame, connection } = connect({ acceptsCantonPartyFrom: (origin) => origin === HOST });
  const party = `Mainnet_User::1220${"a".repeat(64)}`;
  const recipient = { type: "xochi:canton-party", party, generation: 1, handshakeId: 1 };
  const handshake = {
    type: "xochi:provider",
    protocolVersion: 1,
    handshakeId: 1,
    walletUi: "host",
    cantonRecipients: true,
    available: false,
  };
  const seen: (string | null)[] = [];
  connection.onCantonParty(() => seen.push(connection.cantonParty()));
  frame.receive(recipient);
  frame.receive(handshake);
  frame.receive(recipient, "https://elsewhere.example");
  frame.receive(recipient, HOST, frame.stranger);
  frame.receive({ ...recipient, extra: true });
  expect(seen).toEqual([]);
  frame.receive(recipient);
  frame.receive({ ...recipient, party: null, generation: 2 });
  expect(seen).toEqual([party, null]);
  frame.receive({ ...recipient, generation: 3 });
  const previous = connection.cantonRecipient();
  frame.receive({ ...handshake, handshakeId: 2 });
  frame.receive({ ...recipient, generation: 4 });
  expect(connection.cantonParty()).toBeNull();
  expect(seen).toEqual([party, null, party, null]);
  frame.receive({ ...recipient, handshakeId: 2 });
  expect(connection.cantonRecipient()).not.toBe(previous);
  frame.receive({ ...handshake, handshakeId: 2, walletUi: "widget" });
  expect(connection.cantonParty()).toBeNull();
  frame.receive({ ...handshake, handshakeId: 3 });
  frame.receive({ ...recipient, handshakeId: 3 });
  connection.destroy();
  expect(connection.cantonParty()).toBeNull();
  expect(seen).toEqual([party, null, party, null, party, null, party, null]);

  const thirdParty = connect({ acceptsCantonPartyFrom: () => false });
  thirdParty.frame.receive(handshake);
  thirdParty.frame.receive(recipient);
  expect(thirdParty.connection.cantonParty()).toBeNull();
});

it("asks only a host that offered it to connect Canton, and reads its answer", async () => {
  const { frame, connection } = connect({ acceptsCantonPartyFrom: (origin) => origin === HOST });
  const handshake = {
    type: "xochi:provider",
    protocolVersion: 1,
    handshakeId: 1,
    walletUi: "host",
    cantonRecipients: true,
    available: false,
  };
  const changes: boolean[] = [];
  connection.onCantonParty(() => changes.push(connection.canConnectCanton()));

  frame.receive(handshake);
  expect(connection.canConnectCanton()).toBe(false);
  expect(await connection.connectCanton()).toBe("failed");
  frame.take();

  frame.receive({ ...handshake, cantonConnect: true });
  expect(connection.canConnectCanton()).toBe(true);
  expect(JSON.parse(frame.take().at(-1)?.message ?? "null")).toMatchObject({
    type: "xochi:provider:ack",
    cantonRecipients: true,
    cantonConnect: true,
  });

  const declined = connection.connectCanton();
  const ask = JSON.parse(frame.take().at(-1)?.message ?? "null");
  expect(ask).toEqual({ type: "xochi:canton-connect", id: ask.id, handshakeId: 1 });
  frame.receive({ type: "xochi:rpc:result", id: ask.id, result: "declined" });
  expect(await declined).toBe("declined");

  const unknown = connection.connectCanton();
  const second = JSON.parse(frame.take().at(-1)?.message ?? "null");
  frame.receive({ type: "xochi:rpc:result", id: second.id, result: "party::1220ab" });
  expect(await unknown).toBe("failed");

  // A new handshake that no longer offers it withdraws the offer and its answer.
  const stale = connection.connectCanton();
  const third = JSON.parse(frame.take().at(-1)?.message ?? "null");
  frame.receive({ ...handshake, handshakeId: 2 });
  frame.receive({ type: "xochi:rpc:result", id: third.id, result: "connected" });
  expect(await stale).toBe("failed");
  expect(connection.canConnectCanton()).toBe(false);
  expect(changes).toEqual([true, false]);

  const thirdParty = connect({ acceptsCantonPartyFrom: () => false });
  thirdParty.frame.receive({ ...handshake, cantonConnect: true });
  expect(thirdParty.connection.canConnectCanton()).toBe(false);
  expect(JSON.parse(thirdParty.frame.take().at(-1)?.message ?? "null")).not.toHaveProperty(
    "cantonConnect",
  );
  connection.destroy();
});
