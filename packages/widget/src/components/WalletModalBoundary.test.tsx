// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { WALLET_MODAL_MAX_RECOVERIES, WalletModalBoundary } from "./WalletModalBoundary.js";

afterEach(cleanup);

/** Throws `invalid border=0` (cuer 0.0.3 on qr >= 0.6) on every render while `broken`. */
function brokenQr() {
  const state = { broken: true, caught: 0 };
  function Qr() {
    if (state.broken) throw new RangeError("invalid border=0");
    return <span>wallet options</span>;
  }
  return { state, Qr };
}

describe("WalletModalBoundary", () => {
  it("remounts after a render error instead of unmounting the widget", () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    const { state, Qr } = brokenQr();
    render(
      <main>
        <h1>widget</h1>
        <WalletModalBoundary
          onError={() => {
            state.caught += 1;
            state.broken = false;
          }}
        >
          <Qr />
        </WalletModalBoundary>
      </main>,
    );
    expect(screen.getByText("widget")).toBeTruthy();
    expect(screen.getByText("wallet options")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    // The boundary caught it (React's own retry would not log this).
    expect(
      quiet.mock.calls.filter(([m]) => m === "Wallet view failed; remounting the widget"),
    ).toHaveLength(1);
    quiet.mockRestore();
  });

  it("stops remounting after the last recovery and says to reload", () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    const { state, Qr } = brokenQr();
    render(
      <main>
        <h1>widget</h1>
        <WalletModalBoundary onError={() => (state.caught += 1)}>
          <Qr />
        </WalletModalBoundary>
      </main>,
    );
    expect(screen.getByText("widget")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toMatch(/Reload the page/);
    expect(state.caught).toBe(WALLET_MODAL_MAX_RECOVERIES + 1);
    quiet.mockRestore();
  });
});
