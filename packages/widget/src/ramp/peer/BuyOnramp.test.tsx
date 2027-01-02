// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import * as walletAuth from "./walletAuth.js";
import * as peerSdk from "@zkp2p/sdk";
import { BuyOnramp } from "./BuyOnramp.js";
import { buyerHarness, MemoryExtension, SIGNAL_TX } from "../../test/buyerPort.js";
import { buildRampIntent } from "../availability/model.js";
import { createPeerBuyerDriver } from "./buyerDriver.js";
import { fetchPeerCapabilities, peerConfiguration } from "./discovery.js";
import { getRampSummary } from "../recovery/summaries.js";
import { createPeerOnrampProvider, type PeerOnrampRuntime } from "./onramp.js";
import { waitForPeerInitialization } from "./environment.js";
import recorded from "./fixtures/usd-best-by-platform.json";
import type { PublicClient, WalletClient } from "viem";

vi.mock("@zkp2p/sdk", { spy: true });

const runtimes: PeerOnrampRuntime[] = [];
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
  for (const runtime of runtimes.splice(0)) runtime.dispose();
});

/** Review the quote, accept the disclosures and press checkout. */
async function checkout() {
  await screen.findByText("You pay");
  fireEvent.click(screen.getByRole("button", { name: "Hold to buy" }));
}

it("detects an already initialized standalone bridge immediately", async () => {
  const { createPeerExtensionSdk } = await vi.importActual<typeof peerSdk>("@zkp2p/sdk");
  vi.stubGlobal("peer", { checkConnectionStatus: async () => "connected" });
  const extension = createPeerExtensionSdk();
  vi.useFakeTimers();
  await waitForPeerInitialization(extension.isAvailable);
  expect(await extension.getState()).toBe("ready");
  expect(vi.getTimerCount()).toBe(0);
});

it("waits for a late standalone bridge and treats a bare event as a hint", async () => {
  const { createPeerExtensionSdk } = await vi.importActual<typeof peerSdk>("@zkp2p/sdk");
  const extension = createPeerExtensionSdk();
  vi.useFakeTimers();
  const ready = waitForPeerInitialization(extension.isAvailable).then(extension.getState);
  window.dispatchEvent(new Event("peer#initialized"));
  expect(vi.getTimerCount()).toBe(1);
  vi.stubGlobal("peer", { checkConnectionStatus: async () => "connected" });
  window.dispatchEvent(new Event("peer#initialized"));
  expect(await ready).toBe("ready");
  expect(vi.getTimerCount()).toBe(0);
});

it("bounds the standalone wait and immediately rechecks a bridge added afterward", async () => {
  const { createPeerExtensionSdk } = await vi.importActual<typeof peerSdk>("@zkp2p/sdk");
  const extension = createPeerExtensionSdk();
  vi.useFakeTimers();
  const missing = waitForPeerInitialization(extension.isAvailable).then(extension.getState);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(await missing).toBe("needs_install");
  vi.stubGlobal("peer", { checkConnectionStatus: async () => "connected" });
  await waitForPeerInitialization(extension.isAvailable);
  expect(await extension.getState()).toBe("ready");
  expect(vi.getTimerCount()).toBe(0);
});

it("without a host bridge, opens Buy in a new tab and keeps the embedded quote ready for recheck", async () => {
  vi.spyOn(window, "parent", "get").mockReturnValue({} as Window);
  window.history.replaceState(null, "", "/embed?hostOrigin=https://untrusted.example");
  const h = await buyerHarness(Date.now());
  runtimes.push(h.runtime);
  h.extension.state = "needs_install";
  const open = vi.spyOn(window, "open");
  const install = vi.spyOn(h.extension, "openInstallPage");
  render(<BuyOnramp intent={h.intent} offer={h.offer} runtime={h.runtime} />);
  await checkout();
  await screen.findByText("Peer can't run inside this page.");
  expect(screen.getByText("You pay")).toBeTruthy();
  const link = screen.getByRole<HTMLAnchorElement>("link", { name: "Open Buy" });
  const destination = new URL(link.href);
  expect(link.target).toBe("_blank");
  expect(link.rel.split(" ")).toContain("noopener");
  // The label is the whole prompt: no explanatory copy beside it.
  expect(link.parentElement!.textContent).toBe(
    "Peer can't run inside this page.Open BuyCheck extension again",
  );
  expect(destination.origin).toBe(window.location.origin);
  expect(destination.pathname + destination.search).toBe(
    "/embed?initialTab=trade&initialMode=onramp",
  );
  expect(new URLSearchParams(destination.hash.slice("#peer-buy?".length)).get("rail")).toBe(
    h.offer.rail.id,
  );
  expect(destination.href).not.toContain(h.intent.recipient);

  h.extension.state = "ready";
  fireEvent.click(screen.getByRole("button", { name: "Check extension again" }));
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: "Check extension again" })).toBeNull(),
  );
  expect(open).not.toHaveBeenCalled();
  expect(install).not.toHaveBeenCalled();
  expect(h.counts()).toEqual({ signals: 0, fulfills: 0 });
});

it("waits for a late bridge inside a frame too, so an installed extension is detected", async () => {
  vi.spyOn(window, "parent", "get").mockReturnValue({} as Window);
  const { createPeerExtensionSdk } = await vi.importActual<typeof peerSdk>("@zkp2p/sdk");
  const extension = createPeerExtensionSdk();
  vi.useFakeTimers();
  const ready = waitForPeerInitialization(extension.isAvailable).then(extension.getState);
  expect(vi.getTimerCount()).toBe(1);
  vi.stubGlobal("peer", { checkConnectionStatus: async () => "connected" });
  window.dispatchEvent(new Event("peer#initialized"));
  expect(await ready).toBe("ready");
  expect(vi.getTimerCount()).toBe(0);
});

it("times out a pending bridge and ignores its late readiness", async () => {
  const h = await buyerHarness(Date.now());
  runtimes.push(h.runtime);
  let resolve!: (value: "ready") => void;
  vi.spyOn(h.extension, "getState").mockReturnValueOnce(
    new Promise((done) => {
      resolve = done;
    }),
  );
  const version = vi.spyOn(h.extension, "getVersion");
  render(<BuyOnramp intent={h.intent} offer={h.offer} runtime={h.runtime} />);
  await screen.findByText("You pay");
  vi.useFakeTimers();
  fireEvent.click(screen.getByRole("button", { name: "Hold to buy" }));
  expect(screen.getByText("Checking Peer extension…")).toBeTruthy();
  await act(() => vi.advanceTimersByTimeAsync(10_000));
  expect(
    screen.getByText("Peer extension didn’t answer. Open it once in your browser."),
  ).toBeTruthy();
  await act(async () => resolve("ready"));
  expect(version).not.toHaveBeenCalled();
  expect(
    screen.getByText("Peer extension didn’t answer. Open it once in your browser."),
  ).toBeTruthy();
  expect(screen.queryByRole("link")).toBeNull();
  expect(h.counts()).toEqual({ signals: 0, fulfills: 0 });
});

it("ignores an extension check from a superseded quote", async () => {
  const first = await buyerHarness(Date.now());
  const next = await buyerHarness(Date.now(), "0x2222222222222222222222222222222222222222");
  runtimes.push(first.runtime, next.runtime);
  let resolve!: (value: "ready") => void;
  const pending = new Promise<"ready">((done) => {
    resolve = done;
  });
  const check = vi.spyOn(first.extension, "getState").mockReturnValueOnce(pending);
  const onSubmit = vi.fn();
  const view = render(
    <BuyOnramp
      intent={first.intent}
      offer={first.offer}
      runtime={first.runtime}
      onSubmit={onSubmit}
    />,
  );
  await checkout();
  await waitFor(() => expect(check).toHaveBeenCalledOnce());
  view.rerender(
    <BuyOnramp
      intent={next.intent}
      offer={next.offer}
      runtime={next.runtime}
      onSubmit={onSubmit}
    />,
  );
  await act(async () => resolve("ready"));
  expect(screen.queryByText("Checking Peer extension…")).toBeNull();
  expect(onSubmit).not.toHaveBeenCalled();
  expect(first.counts().signals).toBe(0);
  expect(next.counts().signals).toBe(0);
});

it("shows a desktop quote with no extension and asks for setup only at checkout", async () => {
  const h = await buyerHarness(Date.now());
  runtimes.push(h.runtime);
  h.extension.state = "needs_install";
  const state = vi.spyOn(h.extension, "getState");
  render(<BuyOnramp intent={h.intent} offer={h.offer} runtime={h.runtime} />);
  await screen.findByText("You pay");
  expect(document.querySelector(`time[datetime="${h.preview.expires_at}"]`)).toBeTruthy();
  // Paying comes later, from the buyer's own app: the steps say so before the hold.
  expect(screen.getByText(/pay in your app/)).toBeTruthy();
  expect(screen.queryByText(/Buy on desktop/)).toBeNull();
  expect(screen.queryByRole("button", { name: "Install Peer extension" })).toBeNull();
  expect(state).not.toHaveBeenCalled();

  await checkout();
  await screen.findByText(/Peer extension not found/);
  expect(screen.queryByRole("link")).toBeNull();
  expect(h.counts()).toEqual({ signals: 0, fulfills: 0 });

  h.extension.state = "needs_connection";
  await checkout();
  fireEvent.click(await screen.findByRole("button", { name: "Connect Peer extension" }));
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: "Connect Peer extension" })).toBeNull(),
  );
  expect(h.counts()).toEqual({ signals: 0, fulfills: 0 });
  await checkout();
  await screen.findByRole("button", { name: "Capture payment in Peer" });
  expect(h.counts()).toEqual({ signals: 1, fulfills: 0 });
});

it("shows a quote on mobile web and sends checkout to desktop", async () => {
  const ua = vi.spyOn(navigator, "userAgent", "get").mockReturnValue("iPhone Mobile");
  const h = await buyerHarness(Date.now());
  runtimes.push(h.runtime);
  render(<BuyOnramp intent={h.intent} offer={h.offer} runtime={h.runtime} />);
  await screen.findByText("You pay");
  expect(document.querySelector(`time[datetime="${h.preview.expires_at}"]`)).toBeTruthy();
  expect(screen.queryByText(/Buy on desktop/)).toBeNull();
  await checkout();
  await screen.findByText("Buy on desktop");
  expect(screen.queryByRole("button", { name: "Install Peer extension" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Connect Peer extension" })).toBeNull();
  expect(h.counts()).toEqual({ signals: 0, fulfills: 0 });
  expect(h.extension.opens).toBe(0);
  ua.mockRestore();
});

it("asks a desktop browser without the extension for Chrome or Brave at checkout", async () => {
  const ua = vi
    .spyOn(navigator, "userAgent", "get")
    .mockReturnValue("Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0");
  const h = await buyerHarness(Date.now());
  runtimes.push(h.runtime);
  const runtime = h.createRuntime(undefined, true);
  runtimes.push(runtime);
  render(<BuyOnramp intent={h.intent} offer={h.offer} runtime={runtime} />);
  await checkout();
  await screen.findByText("Use Chrome or Brave");
  expect(screen.queryByText("Buy on desktop")).toBeNull();
  expect(h.counts()).toEqual({ signals: 0, fulfills: 0 });
  ua.mockRestore();
});

it("keeps an embedded extension with a broken version API on the update path", async () => {
  vi.spyOn(window, "parent", "get").mockReturnValue({} as Window);
  const h = await buyerHarness(Date.now());
  runtimes.push(h.runtime);
  vi.spyOn(h.extension, "getVersion").mockRejectedValue(new Error());
  render(<BuyOnramp intent={h.intent} offer={h.offer} runtime={h.runtime} />);
  await checkout();
  await screen.findByText(/Peer extension out of date/);
  expect(screen.queryByRole("link", { name: "Open new tab" })).toBeNull();
  expect(h.counts().signals).toBe(0);
});

it.each([
  ["expiry renewal", 2, 1],
  ["stale original", 1, 0],
  ["original expires during review", 2, 1],
  ["expired rediscovery", 2, 0],
  ["rediscovery expires during exact quote", 2, 1],
  ["expired exact quote", 2, 1],
  ["changed economics on rediscovery", 2, 0],
  ["changed economics on exact quote", 2, 1],
  ["changed maker on exact quote", 2, 1],
  ["changed payee on exact quote", 2, 1],
  ["changed settlement on exact quote", 2, 1],
  ["expires during curator gating", 3, 1],
  ["expires during transaction preparation", 3, 1],
  ["expires during wallet identity reads", 3, 1],
  ["expires while a wallet identity read rejects", 3, 1],
  ["expires while a wallet identity read hangs", 3, 1],
  ["expires while the wallet account changes", 3, 1],
  ["expires while the recovery checkpoint is written", 3, 1],
  ["wallet account changes before expiry", 3, 1],
  ["wallet identity read rejects before expiry", 3, 1],
  ["curator rejects before expiry", 3, 1],
  ["transaction preparation rejects before expiry", 3, 1],
  ["recovery checkpoint write fails before expiry", 3, 1],
  ["wallet prompt rejects with an expiry message", 3, 1],
  ["wallet declines the purchase transaction", 3, 1],
  ["wallet declines the Peer signature", 3, 1],
] as const)("handles %s in Buy", async (scenario, discoveryCalls, exactCalls) => {
  const now = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(now);
  const config = peerConfiguration();
  const address = "0x1111111111111111111111111111111111111111";
  const intent = buildRampIntent({
    direction: "onramp",
    amount: "25000000",
    currency: "USD",
    recipient: address,
    settlement: config.settlement,
  });
  const source = recorded.responseObject.platformQuotes.find((row) => row.platform === "wise")!;
  const terms = {
    ...source.bestQuote!,
    intent: {
      ...source.bestQuote!.intent,
      toAddress: address,
      depositId: 123,
      escrowAddress: config.escrow,
      payeeDetails: `0x${"3".repeat(64)}`,
    },
  };
  const expiry = (offset: number) => new Date(now + offset).toISOString();
  const discovery = (offset: number, freshTerms = terms) => ({
    ...recorded,
    responseObject: {
      ...recorded.responseObject,
      quoteExpiresAt: expiry(offset),
      platformQuotes: [{ ...source, bestQuote: freshTerms }],
    },
  });
  const exactTerms = structuredClone(terms);
  if (scenario === "changed economics on exact quote") exactTerms.fiatAmount = "26000000";
  if (scenario === "changed maker on exact quote") exactTerms.intent.depositId++;
  if (scenario === "changed payee on exact quote")
    exactTerms.intent.payeeDetails = `0x${"4".repeat(64)}`;
  if (scenario === "changed settlement on exact quote") {
    exactTerms.intent.escrowAddress = "0x2222222222222222222222222222222222222222";
  }
  const reads = {
    bestByPlatform: vi
      .fn()
      .mockResolvedValueOnce(discovery(10_000))
      .mockResolvedValueOnce(
        discovery(
          scenario === "expired rediscovery" ? -1 : 20_000,
          scenario === "changed economics on rediscovery"
            ? { ...terms, fiatAmount: "26000000" }
            : terms,
        ),
      )
      .mockResolvedValue(discovery(30_000)),
    quote: vi.fn(async () => {
      if (scenario === "original expires during review") clock.mockReturnValue(now + 10_001);
      if (scenario === "rediscovery expires during exact quote")
        clock.mockReturnValue(now + 20_001);
      return {
        ...recorded,
        responseObject: {
          ...recorded.responseObject,
          quoteExpiresAt: expiry(scenario === "expired exact quote" ? -1 : 25_000),
          platformQuotes: undefined,
          quotes: [exactTerms],
        },
      };
    }),
  };
  const { offers } = await fetchPeerCapabilities(intent, { reads });
  expect(offers).toHaveLength(1);
  const sendTransaction = vi.fn();
  const signTypedData = vi.fn();
  const signMessage = vi.fn();
  const checkpoint = vi.fn(() => {
    if (scenario === "expires while the recovery checkpoint is written")
      clock.mockReturnValue(now + 25_000);
    if (scenario === "recovery checkpoint write fails before expiry")
      throw new Error("storage unavailable");
  });
  const removeCheckpoint = vi.fn();
  let resolveIdentity!: (addresses: string[]) => void;
  const pendingIdentity = new Promise<string[]>((resolve) => {
    resolveIdentity = resolve;
  });
  const pendingWallet = scenario === "expires while a wallet identity read hangs";
  const getAddresses = vi.fn(async () => {
    await Promise.resolve();
    if (pendingWallet) return pendingIdentity;
    if (
      scenario === "expires during wallet identity reads" ||
      scenario === "expires while a wallet identity read rejects" ||
      scenario === "expires while the wallet account changes"
    )
      clock.mockReturnValue(now + 25_000);
    if (
      scenario === "expires while a wallet identity read rejects" ||
      scenario === "wallet identity read rejects before expiry"
    )
      throw new Error("wallet unavailable");
    if (
      scenario === "expires while the wallet account changes" ||
      scenario === "wallet account changes before expiry"
    )
      return [];
    return [address];
  });
  const prepare = vi.fn(async () => {
    await Promise.resolve();
    if (scenario === "expires during transaction preparation") clock.mockReturnValue(now + 25_000);
    if (scenario === "transaction preparation rejects before expiry")
      throw new Error("could not prepare");
    return {
      to: config.orchestrator as `0x${string}`,
      data: "0x" as const,
      value: 0n,
      chainId: 8453,
    };
  });
  const sign = vi.spyOn(walletAuth, "peerSignIntentV3").mockImplementation(async () => {
    await Promise.resolve();
    if (scenario === "expires during curator gating") clock.mockReturnValue(now + 25_000);
    if (scenario === "curator rejects before expiry") throw new Error("provider declined");
    if (scenario === "wallet declines the Peer signature")
      throw Object.assign(new Error("User rejected the request."), { code: 4001 });
    return {
      offchainId: "fixture",
      signedIntent: `0x${"ab".repeat(65)}`,
      signatureExpiration: "123",
      // Peer's service fee, signed: 25.239777 gross less 0.95% delivers the reviewed 25 USDC.
      intentData: {
        payerCommitment: "0x",
        referralFees: [{ recipient: `0x${"5".repeat(40)}`, fee: "9500000000000000" }],
      },
    } as peerSdk.SignIntentV3ResponseObject;
  });
  const { Zkp2pClient: SDK } = await vi.importActual<typeof peerSdk>("@zkp2p/sdk");
  vi.spyOn(peerSdk, "Zkp2pClient").mockImplementation(
    class extends SDK {
      constructor(...args: ConstructorParameters<typeof SDK>) {
        super(...args);
        this.signalIntent.prepare = prepare;
      }
    },
  );
  const walletPrompt = scenario === "wallet prompt rejects with an expiry message";
  const identityFailure =
    scenario === "wallet account changes before expiry" ||
    scenario === "wallet identity read rejects before expiry";
  const checkpointFailure = scenario === "recovery checkpoint write fails before expiry";
  const curatorFailure = scenario === "curator rejects before expiry";
  const preparationFailure = scenario === "transaction preparation rejects before expiry";
  const expiredCheckpoint = scenario === "expires while the recovery checkpoint is written";
  if (walletPrompt) sendTransaction.mockRejectedValue(new Error("quote_expired"));
  const txDeclined = scenario === "wallet declines the purchase transaction";
  const signDeclined = scenario === "wallet declines the Peer signature";
  if (txDeclined)
    sendTransaction.mockRejectedValue(
      Object.assign(new Error("User rejected the request."), { name: "UserRejectedRequestError" }),
    );
  const driver = createPeerBuyerDriver({
    wallet: {
      account: { address },
      sendTransaction,
      signTypedData,
      signMessage,
      getChainId: async () => 8453,
      getAddresses,
    } as unknown as WalletClient,
    publicClient: {
      chain: { id: 8453 },
      getCode: async () => undefined,
    } as unknown as PublicClient,
    reads,
    resumeStorage: { getItem: () => null, setItem: checkpoint, removeItem: removeCheckpoint },
  });
  const extension = new MemoryExtension();
  const runtime = createPeerOnrampProvider({
    user: address,
    driver,
    extension,
    reads,
    desktop: true,
  });
  const previewCall = vi.spyOn(runtime.provider, "preview");
  runtimes.push(runtime);
  // The quote starts on mount: a stale original is already stale by then.
  if (scenario === "stale original") clock.mockReturnValue(now + 10_001);
  render(<BuyOnramp intent={intent} offer={offers[0]!} runtime={runtime} />);
  if (
    scenario.startsWith("expires ") ||
    scenario.endsWith("before expiry") ||
    walletPrompt ||
    txDeclined ||
    signDeclined
  ) {
    if (pendingWallet) {
      await screen.findByText("You pay");
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      fireEvent.click(screen.getByRole("button", { name: "Hold to buy" }));
      await act(() => vi.waitFor(() => expect(getAddresses).toHaveBeenCalledOnce()));
      await act(() => vi.advanceTimersByTimeAsync(25_000));
      expect(screen.getByText("Not started. Nothing sent.")).toBeTruthy();
      await act(async () => resolveIdentity([address]));
    } else {
      await checkout();
      await screen.findByText(
        walletPrompt
          ? "Don’t pay again."
          : txDeclined || signDeclined
            ? "You declined in your wallet. Nothing was sent."
            : identityFailure
              ? "Check your wallet is on Base. Nothing sent."
              : checkpointFailure || preparationFailure || curatorFailure
                ? "Peer couldn't start it. Nothing sent. Try a new quote."
                : "Not started. Nothing sent.",
      );
    }
    // The wallet's identity is checked before Peer's signing prompt, so a changed or
    // unreadable wallet is never asked to sign a Peer request.
    const walletRead =
      identityFailure ||
      scenario === "expires during wallet identity reads" ||
      scenario === "expires while a wallet identity read rejects" ||
      scenario === "expires while the wallet account changes";
    expect(sign).toHaveBeenCalledTimes(walletRead ? 0 : 1);
    expect(prepare).toHaveBeenCalledTimes(
      scenario === "expires during curator gating" || curatorFailure || walletRead || signDeclined
        ? 0
        : 1,
    );
    expect(checkpoint).toHaveBeenCalledTimes(
      walletPrompt || expiredCheckpoint || checkpointFailure || txDeclined ? 1 : 0,
    );
    // A declined transaction was never broadcast: its recovery binding goes too.
    expect(removeCheckpoint).toHaveBeenCalledTimes(
      expiredCheckpoint || checkpointFailure || txDeclined ? 1 : 0,
    );
    const quoted = await previewCall.mock.results[0]!.value;
    const summary = getRampSummary(quoted.operation_id);
    if (walletPrompt) expect(summary).toMatchObject({ submitted: true, state: "in_doubt" });
    else {
      expect(summary).toBeUndefined();
      // One way forward, never a Confirm that repeats the refused checkout.
      expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Hold to buy" })).toBeNull();
    }
    expect(screen.queryByRole("link")).toBeNull();
  } else if (scenario === "expiry renewal") {
    await screen.findByText("You pay");
    expect(document.querySelector(`time[datetime="${expiry(25_000)}"]`)).toBeTruthy();
    // The renewed offer quotes on its own and is ready to hold.
    expect(screen.getByRole("button", { name: "Hold to buy" }).getAttribute("aria-disabled")).toBe(
      "false",
    );
  } else {
    await screen.findByText(
      scenario === "stale original" || scenario === "original expires during review"
        ? /Quote expired/
        : /Peer quote unavailable/,
    );
    expect(screen.queryByText("You pay")).toBeNull();
  }
  expect(reads.bestByPlatform).toHaveBeenCalledTimes(discoveryCalls);
  expect(reads.quote).toHaveBeenCalledTimes(exactCalls);
  expect(sendTransaction).toHaveBeenCalledTimes(walletPrompt || txDeclined ? 1 : 0);
  expect(signTypedData).not.toHaveBeenCalled();
  expect(signMessage).not.toHaveBeenCalled();
  expect(extension.opens).toBe(0);
});

it.each([
  ["26.1", "26.10", "0.5", "0.50"],
  ["26", "26", "1", "1"],
  // Never fewer digits than Peer quotes.
  ["26.123", "26.123", "0.239777", "0.239777"],
])("notes a %s USD quote as %s, and a fiat fee alike", async (pay, exact, fee, noted) => {
  const h = await buyerHarness(Date.now());
  runtimes.push(h.runtime);
  const atomic = (figure: string) => String(Math.round(Number(figure) * 1e6));
  const { asset } = h.preview.pay;
  Object.assign(h.preview, {
    pay: { asset, atomic: atomic(pay) },
    fees: [{ code: "peer_fee", money: { asset, atomic: atomic(fee) } }],
  });
  render(<BuyOnramp intent={h.intent} offer={h.offer} runtime={h.runtime} />);
  await screen.findByText("You pay");
  fireEvent.click(screen.getByRole("button", { name: "Quote details" }));
  expect(screen.getByRole("dialog", { name: "Quote details" }).textContent).toMatch(
    new RegExp(`Exact quote${exact} USDFeesPeer fee: ${noted} USD$`),
  );
});

it("reviews exact economics, names wallet actions and waits for receipt confirmation", async () => {
  const h = await buyerHarness(Date.now());
  runtimes.push(h.runtime);
  render(<BuyOnramp intent={h.intent} offer={h.offer} runtime={h.runtime} />);
  expect(h.extension.opens).toBe(0);
  await screen.findByText("You pay");
  expect(document.querySelector(`time[datetime="${h.preview.expires_at}"]`)).toBeTruthy();
  expect(screen.getByText(/Peer fee: /)).toBeTruthy();
  // Lead figures: what the buyer sends (the quote rounded up to cents) and gets; the
  // exact quote, with every provider decimal, is under (i).
  const lead = document.querySelector(".ramp-quote__lead")!.textContent;
  expect(lead).toBe("You pay26.00 USDYou get25 USDCRate1:1.04");
  expect(lead).not.toMatch(/fee/i);
  fireEvent.click(screen.getByRole("button", { name: "Quote details" }));
  // The fee, in USDC, and the receiving wallet are under (i), so the lead never mixes units.
  const about = screen.getByRole("dialog", { name: "Quote details" });
  expect(about.textContent).toBe(
    `Your name is tied to this walletTo wallet${h.intent.recipient.slice(0, 10)}…${h.intent.recipient.slice(-8)}Exact quote25.996971 USDFeesPeer fee: 0.239777 USDC`,
  );
  expect(within(about).getByTitle(h.intent.recipient)).toBeTruthy();
  // Where the USDC goes is also read with the hold, before any wallet prompt.
  expect(
    screen.getByText(/Holding accepts the quote and terms\. To 0x1111…1111\./, {
      selector: ".ramp-consent__accepts",
    }),
  ).toBeTruthy();
  // Terms sit behind one (i), so the review never grows; the hold still names every fact.
  const terms = screen.getByRole("button", { name: "Terms" });
  const describedBy = screen
    .getByRole("button", { name: "Hold to buy" })
    .getAttribute("aria-describedby")!
    .split(" ")
    .at(-1)!;
  expect(document.getElementById(describedBy)?.textContent).toMatch(/No refund for expired/);
  // Steps stay visible above consent, outside the collapsed terms.
  const steps = screen.getByText("Approve, pay in your app, capture, confirm.");
  expect(steps.closest("[hidden]")).toBeNull();
  expect(document.getElementById(describedBy)?.textContent).not.toMatch(/Pay from your own/);
  expect(
    document
      .getElementById(terms.getAttribute("aria-controls")!)
      ?.contains(document.getElementById(describedBy)),
  ).toBe(true);
  expect(screen.queryByRole("list")).toBeNull();
  fireEvent.click(terms);
  expect(terms.getAttribute("aria-expanded")).toBe("true");
  const facts = screen.getByRole("list");
  expect(within(facts).getAllByRole("listitem")).toHaveLength(5);
  expect(within(facts).getByText(/No refund for expired or unverifiable payments\./)).toBeTruthy();
  // No checkbox: holding is the consent.
  expect(screen.queryByRole("checkbox")).toBeNull();
  const approve = screen.getByRole("button", { name: "Hold to buy" });
  expect(approve.getAttribute("aria-disabled")).toBe("false");
  fireEvent.click(approve);
  await screen.findByRole("button", { name: "Capture payment in Peer" });
  expect(h.extension.opens).toBe(0);
  expect(screen.queryByText("USDC received")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Capture payment in Peer" }));
  expect(h.extension.opens).toBe(1);
  h.setPayout("held");
  await act(async () => {
    h.extension.deliver(h.goodCapture());
  });
  // The captured payment is confirmed on Base with no further click.
  await screen.findByText("Held by Peer");
  expect(h.counts().fulfills).toBe(1);
  expect(screen.queryByRole("button", { name: "Confirm payment" })).toBeNull();
  expect(screen.queryByText("USDC received")).toBeNull();
  h.setPayout("released");
  fireEvent.click(screen.getByRole("button", { name: "Check status" }));
  await screen.findByText("25 USDC bought");
  expect(h.counts()).toEqual({ signals: 1, fulfills: 1 });
});

it("names each checkout stage and keeps the purchase transaction as a receipt", async () => {
  const h = await buyerHarness(Date.now());
  runtimes.push(h.runtime);
  const release = h.holdSignal();
  render(<BuyOnramp intent={h.intent} offer={h.offer} runtime={h.runtime} />);
  await screen.findByText("You pay");
  fireEvent.click(screen.getByRole("button", { name: "Hold to buy" }));
  // Held at Base confirmation: the wait is named and the transaction is already shareable.
  await screen.findByText("Confirming on Base");
  const link = screen.getByRole("link", { name: new RegExp(SIGNAL_TX) });
  expect(link.getAttribute("href")).toBe(`https://basescan.org/tx/${SIGNAL_TX}`);
  const quoted = getRampSummary(h.preview.operation_id);
  expect(quoted?.signal_tx).toBe(SIGNAL_TX);
  await act(async () => release());
  await screen.findByRole("button", { name: "Capture payment in Peer" });
  // The receipt stays with the purchase after the intent is on-chain.
  expect(screen.getByRole("link", { name: /^View transaction/ }).getAttribute("href")).toBe(
    `https://basescan.org/tx/${SIGNAL_TX}`,
  );
  expect(screen.queryByText("Confirming on Base")).toBeNull();
});

it.each(["recipient", "currency", "amount", "rail", "revision"])(
  "clears approval when bound %s changes",
  async (field) => {
    const h = await buyerHarness(Date.now());
    runtimes.push(h.runtime);
    const view = render(<BuyOnramp intent={h.intent} offer={h.offer} runtime={h.runtime} />);
    await screen.findByRole("button", { name: "Hold to buy" });
    const intent = structuredClone(h.intent),
      offer = structuredClone(h.offer);
    if (field === "recipient") intent.recipient = "0x2222222222222222222222222222222222222222";
    if (field === "currency") intent.fiat.currency = "EUR";
    if (field === "amount")
      intent.exact.money.atomic = "26000000" as typeof intent.exact.money.atomic;
    if (field === "rail") offer.offer_id = "new_offer";
    if (field === "revision") offer.capability_revision = "new_revision";
    view.rerender(<BuyOnramp intent={intent} offer={offer} runtime={h.runtime} />);
    // A new binding is a new quote, fetched on its own: nothing was signed.
    await screen.findByRole("button", { name: /^(Hold to buy|Try again)$/ });
    expect(h.counts().signals).toBe(0);
    expect(h.extension.opens).toBe(0);
  },
);

it("reads the offers again on Try again when the rails can, not the same offer", async () => {
  const h = await buyerHarness(Date.now());
  runtimes.push(h.runtime);
  const preview = vi
    .spyOn(h.runtime.provider, "preview")
    .mockRejectedValueOnce(new Error("provider_declined"));
  const onStale = vi.fn();
  render(<BuyOnramp intent={h.intent} offer={h.offer} runtime={h.runtime} onStale={onStale} />);
  fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
  expect(onStale).toHaveBeenCalledOnce();
  expect(preview).toHaveBeenCalledOnce();
});

it("replaces a lapsed quote in place while its offer is valid and someone is here", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  vi.setSystemTime(new Date("2026-11-16T12:00:00.000Z"));
  const h = await buyerHarness(Date.now(), undefined, 30_000);
  runtimes.push(h.runtime);
  render(<BuyOnramp intent={h.intent} offer={h.offer} runtime={h.runtime} />);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(h.quotes()).toBe(1);
  // Someone is at the page: the lapsed quote is read again, silently.
  fireEvent.pointerDown(document.body);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(20_001);
  });
  expect(h.quotes()).toBe(2);
  expect(screen.getByRole("button", { name: "Hold to buy" }).getAttribute("aria-disabled")).toBe(
    "false",
  );
  expect(screen.queryByText(/Quote expired/)).toBeNull();
  expect(screen.queryByText("Getting Peer quote…")).toBeNull();
  // The offer itself lapses next: with no rails here to renew it, one "Try again".
  await act(async () => {
    await vi.advanceTimersByTimeAsync(4 * 60_000);
  });
  expect(h.quotes()).toBe(2);
  expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  expect(h.counts().signals).toBe(0);
});

it("buys nothing for a press that began while a lapsed quote was read again", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  vi.setSystemTime(new Date("2026-11-16T12:00:00.000Z"));
  const h = await buyerHarness(Date.now(), undefined, 30_000);
  runtimes.push(h.runtime);
  render(<BuyOnramp intent={h.intent} offer={h.offer} runtime={h.runtime} />);
  await act(() => vi.advanceTimersByTimeAsync(0));
  const quote = h.runtime.provider.preview.bind(h.runtime.provider);
  let land!: () => void;
  const landed = new Promise<void>((resolve) => (land = resolve));
  vi.spyOn(h.runtime.provider, "preview").mockImplementationOnce(async (...args) => {
    await landed;
    return quote(...args);
  });
  const ready = vi.spyOn(h.runtime, "checkReadiness");
  fireEvent.pointerDown(document.body);
  await act(() => vi.advanceTimersByTimeAsync(20_001));
  const hold = screen.getByRole("button", { name: "Hold to buy" });
  expect(hold.getAttribute("aria-disabled")).toBe("true");
  fireEvent.pointerDown(hold, { button: 0, pointerId: 1 });
  await act(async () => {
    land();
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(hold.getAttribute("aria-disabled")).toBe("false");
  expect(hold.isConnected).toBe(true);
  fireEvent.pointerUp(hold, { pointerId: 1 });
  await act(async () => {
    fireEvent.click(hold);
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(ready).not.toHaveBeenCalled();
  expect(h.counts().signals).toBe(0);
});

it("keeps the shown quote when the rails renew the same offer", async () => {
  const h = await buyerHarness(Date.now());
  runtimes.push(h.runtime);
  const view = render(<BuyOnramp intent={h.intent} offer={h.offer} runtime={h.runtime} />);
  await screen.findByRole("button", { name: "Hold to buy" });
  const offer = structuredClone(h.offer);
  if (offer.availability.state !== "available") throw new Error("offer not available");
  offer.availability.valid_until = new Date(Date.now() + 30_000).toISOString();
  view.rerender(<BuyOnramp intent={h.intent} offer={offer} runtime={h.runtime} />);
  expect(screen.getByText("You pay")).toBeTruthy();
  expect(screen.queryByText("Getting Peer quote…")).toBeNull();
  expect(h.quotes()).toBe(1);
});

it("expires a reviewed quote in place: the hold goes inert and one Try again follows", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-11-16T12:00:00.000Z"));
  const h = await buyerHarness(Date.now());
  runtimes.push(h.runtime);
  render(<BuyOnramp intent={h.intent} offer={h.offer} runtime={h.runtime} />);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
  const hold = screen.getByRole("button", { name: "Hold to buy" });
  expect(hold.getAttribute("aria-disabled")).toBe("false");
  await act(async () => {
    await vi.advanceTimersByTimeAsync(20_001);
  });
  // The harness offer has lapsed too: the silent requote cannot replace it.
  expect(screen.getByRole("button", { name: "Hold to buy" }).getAttribute("aria-disabled")).toBe(
    "true",
  );
  expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  expect(h.counts().signals).toBe(0);
});
