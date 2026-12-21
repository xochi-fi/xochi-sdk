// @vitest-environment jsdom

import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ProviderDisplay } from "./providerCatalog.js";
import type { WorldIdConfig } from "./settings.js";
import { requestWorldIdCredential } from "./flow.js";
import { WorldIdRow, type WorldIdConnectState } from "./WorldIdConnect.js";

const WORLD = {
  environment: "staging",
  appId: "app_staging_test",
  rpId: "rp_test",
  action: "test",
  issuerUrl: "https://issuer.example/",
  providerId: "4",
} as WorldIdConfig;

const PROVIDER = {
  id: "4",
  name: "World ID",
  caption: null,
  initials: "WI",
  logo: null,
  testSigner: true,
} as ProviderDisplay;

const connect = (phase: WorldIdConnectState["phase"]): WorldIdConnectState => ({
  phase,
  nowMs: Date.now(),
  start: vi.fn(),
  proceed: vi.fn(),
  cancel: vi.fn(),
  proveAgain: vi.fn(),
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("World ID first-run recovery copy", () => {
  it("names the simulator on its QR, link and approval step", () => {
    const row = (phase: WorldIdConnectState["phase"]) =>
      render(
        <WorldIdRow
          connect={connect(phase)}
          world={WORLD}
          provider={PROVIDER}
          badge={<span />}
          busy={false}
          network="Base Sepolia"
        />,
      );
    const connector = "https://staging.world.org/verify?t=test";
    const qr = row({ kind: "connecting", uri: connector });
    expect(screen.getByText("Use the simulator, not World App.")).toBeTruthy();
    const link = screen.getByRole("link", { name: "Open simulator" }) as HTMLAnchorElement;
    const destination = new URL(link.href);
    expect(destination.origin).toBe("https://simulator.worldcoin.org");
    expect(destination.searchParams.get("connect_url")).toBe(connector);
    qr.unmount();
    row({ kind: "verifying", step: "app" });
    expect(screen.getByText("Approve in the simulator.")).toBeTruthy();
  });

  it("replaces an unanswered issuer signature with the extension recovery hint", () => {
    vi.useFakeTimers();
    render(
      <WorldIdRow
        connect={connect({ kind: "verifying", step: "issuer" })}
        world={WORLD}
        provider={PROVIDER}
        badge={<span />}
        busy={false}
        network="Base Sepolia"
      />,
    );
    expect(screen.getAllByText(/Checking your World ID proof/)).toHaveLength(2);
    act(() => vi.advanceTimersByTime(20_000));
    expect(
      screen.getByText("No prompt? Turn off other wallet extensions, then retry."),
    ).toBeTruthy();
  });

  it("labels a malformed staging response as the simulator's test answer", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const sign = vi.fn();
    await expect(
      requestWorldIdCredential({
        issuerUrl: WORLD.issuerUrl,
        deployment: {} as never,
        holder: "0x1111111111111111111111111111111111111111",
        sign,
        now: 1,
        idkitResult: {},
        action: WORLD.action,
        environment: WORLD.environment,
        providerId: WORLD.providerId,
      }),
    ).rejects.toThrow("Simulator test answer. Scan again.");
    expect(sign).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledWith(
      "[xochi-widget] World ID result refused",
      expect.arrayContaining([expect.stringMatching(/^protocol_version:/)]),
    );
  });
});
