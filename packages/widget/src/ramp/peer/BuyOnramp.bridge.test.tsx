// @vitest-environment jsdom
/**
 * Buy inside a frame whose first-party host lent its Peer extension: the real
 * `createXochiWidget({ peerExtension })` host and the real `connectToHost`
 * frame bridge (jsdom windows, messages relayed as a browser would), with the
 * frame's own extension missing. Buy reads readiness, connects and captures
 * through the host, and never offers the new-tab handoff.
 */
import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import {
  connectToHost,
  createXochiWidget,
  type HostConnection,
  type PeerExtensionHost,
} from "@xochi/widget-lib";
import { buyerHarness, MemoryExtension } from "../../test/buyerPort.js";
import { PeerIdentityRequired, type PeerOnrampRuntime } from "./onramp.js";

const bridge = vi.hoisted(() => ({ current: null as HostConnection | null }));
vi.mock("../../lib/hostBridge.js", () => ({
  get hostBridge() {
    return bridge.current;
  },
}));
const { BuyOnramp } = await import("./BuyOnramp.js");
const { peerBuyerExtension } = await import("./runtime.js");

const WIDGET = "https://widget.xochi.fi";
const HOST = "https://xochi.fi";
const restore: (() => void)[] = [];
const runtimes: PeerOnrampRuntime[] = [];

afterEach(() => {
  cleanup();
  for (const runtime of runtimes.splice(0)) runtime.dispose();
  for (const undo of restore.splice(0).reverse()) undo();
  bridge.current = null;
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

function relay(win: Window, ownOrigin: string, from: { origin: string; source: Window }) {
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

/** A first-party host lending `hostExtension`, and the frame's end of the bridge. */
async function lend(hostExtension: PeerExtensionHost, firstParty = true) {
  const container = document.createElement("div");
  document.body.append(container);
  const widget = createXochiWidget(container, { params: {}, peerExtension: hostExtension });
  restore.push(() => widget.destroy());
  const frameWin = container.querySelector("iframe")!.contentWindow!;
  // The jsdom window that owns the iframe (vitest's `window` global is a view of it).
  const hostWin = frameWin.parent;
  relay(frameWin, WIDGET, { origin: HOST, source: hostWin });
  relay(hostWin, HOST, { origin: WIDGET, source: frameWin });
  const connection = connectToHost({
    window: frameWin,
    acceptsPeerExtensionFrom: (origin) => firstParty && origin === HOST,
  })!;
  restore.push(() => connection.destroy());
  for (let i = 0; i < 50 && connection.hostProtocol() === "pending"; i++)
    await new Promise((resolve) => setTimeout(resolve, 0));
  for (let i = 0; i < 10; i++) await Promise.resolve();
  bridge.current = connection;
  return connection;
}

async function checkout() {
  fireEvent.click(screen.getByRole("button", { name: "Get quote" }));
  await screen.findByText("You pay");
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(screen.getByRole("button", { name: "Confirm purchase" }));
}

it("completes Buy in the frame through the host's extension, with no handoff", async () => {
  const h = await buyerHarness(Date.now());
  runtimes.push(h.runtime);
  // The frame's own extension is missing, as in any cross-origin frame.
  h.extension.state = "needs_install";
  const host = new MemoryExtension();
  host.state = "needs_connection";
  const hostReads = vi.spyOn(host, "getState");
  const connection = await lend(host);
  // Framed: window.parent is another window from here on.
  vi.spyOn(window, "parent", "get").mockReturnValue({} as Window);
  const runtime = h.createRuntime(
    undefined,
    false,
    undefined,
    peerBuyerExtension(connection.peerExtension()),
  );
  runtimes.push(runtime);
  render(<BuyOnramp intent={h.intent} offer={h.offer} runtime={runtime} />);
  await checkout();

  // The host's extension answers: connect through it, never a handoff link.
  const connect = await screen.findByRole("button", { name: "Connect Peer extension" });
  expect(screen.queryByRole("link")).toBeNull();
  fireEvent.click(connect);
  await vi.waitFor(() =>
    expect(screen.queryByRole("button", { name: "Connect Peer extension" })).toBeNull(),
  );
  expect(hostReads).toHaveBeenCalled();
  const accept = screen.getByRole<HTMLInputElement>("checkbox");
  if (!accept.checked) fireEvent.click(accept);
  fireEvent.click(screen.getByRole("button", { name: "Confirm purchase" }));

  fireEvent.click(await screen.findByRole("button", { name: "Capture payment in Peer" }));
  // The capture opened in the HOST's extension, not the frame's.
  await vi.waitFor(() => expect(host.opens).toBe(1));
  expect(h.extension.opens).toBe(0);
  await act(async () => {
    host.deliver(h.goodCapture());
  });
  fireEvent.click(await screen.findByRole("button", { name: "Confirm payment" }));
  await vi.waitFor(() => expect(h.counts()).toEqual({ signals: 1, fulfills: 1 }));
  expect(screen.queryByRole("link", { name: "Open Buy" })).toBeNull();
});

it("enrolls through the host and requotes in place without repeating checkout", async () => {
  const h = await buyerHarness(Date.now());
  runtimes.push(h.runtime);
  h.setSignalError(new PeerIdentityRequired());
  const host = new MemoryExtension();
  const authenticate = vi.spyOn(host, "authenticate");
  const connection = await lend(host);
  vi.spyOn(window, "parent", "get").mockReturnValue({} as Window);
  const runtime = h.createRuntime(
    undefined,
    false,
    undefined,
    peerBuyerExtension(connection.peerExtension()),
  );
  runtimes.push(runtime);
  const reset = vi.fn();
  render(<BuyOnramp intent={h.intent} offer={h.offer} runtime={runtime} onReset={reset} />);
  await checkout();
  fireEvent.click(await screen.findByRole("button", { name: "Verify in Peer" }));
  await vi.waitFor(() =>
    expect(authenticate).toHaveBeenCalledWith(
      expect.objectContaining({ platform: "wise", actionType: "register_wise" }),
    ),
  );
  await act(async () => {
    host.deliver({
      platform: "wise",
      requestId: "enrollment",
      expiresAt: Date.now() + 60_000,
      metadata: [],
      buyerTeeCapture: { encryptedSessionMaterial: "sealed" },
    });
  });
  // The purchase stays: a fresh quote for the same amount and app, ready to confirm.
  await screen.findByText("Verified with Peer. Confirm to buy.");
  expect(screen.getByRole("button", { name: "Confirm purchase" })).toBeTruthy();
  expect(reset).not.toHaveBeenCalled();
  expect(authenticate).toHaveBeenCalledOnce();
  expect(h.enrollments).toHaveLength(1);
  expect(h.counts()).toEqual({ signals: 1, fulfills: 0 });
});

it("reads a missing host extension as on the host's own page, with no handoff", async () => {
  const h = await buyerHarness(Date.now());
  runtimes.push(h.runtime);
  const host = new MemoryExtension();
  host.state = "needs_install";
  const connection = await lend(host);
  vi.spyOn(window, "parent", "get").mockReturnValue({} as Window);
  const runtime = h.createRuntime(
    undefined,
    false,
    undefined,
    peerBuyerExtension(connection.peerExtension()),
  );
  runtimes.push(runtime);
  render(<BuyOnramp intent={h.intent} offer={h.offer} runtime={runtime} />);
  await checkout();
  // The host waits up to 1 s for a late injection before answering.
  await screen.findByText(/Peer extension is unavailable on this page/, undefined, {
    timeout: 3_000,
  });
  expect(screen.queryByText(/inside this embedded widget/)).toBeNull();
  expect(screen.queryByRole("link")).toBeNull();
});

it("keeps the new-tab handoff when the frame does not trust the host", async () => {
  const h = await buyerHarness(Date.now());
  runtimes.push(h.runtime);
  h.extension.state = "needs_install";
  const connection = await lend(new MemoryExtension(), false);
  expect(connection.peerExtension()).toBeNull();
  vi.spyOn(window, "parent", "get").mockReturnValue({} as Window);
  render(<BuyOnramp intent={h.intent} offer={h.offer} runtime={h.runtime} />);
  await checkout();
  const link = await screen.findByRole<HTMLAnchorElement>("link", { name: "Open Buy" });
  expect(link.target).toBe("_blank");
  expect(link.rel.split(" ")).toContain("noopener");
});
