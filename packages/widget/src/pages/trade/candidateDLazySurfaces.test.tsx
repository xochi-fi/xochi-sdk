// @vitest-environment jsdom

import { Profiler } from "react";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { configureWidget } from "../../config.js";
import { clearWalletSession } from "../../lib/walletSession.js";
import { Trade } from "../Trade.js";
import { FULL_LOOK } from "./embedParams.js";
import { apiStub, renderTrade } from "./harness.js";

beforeAll(() => {
  configureWidget({
    apiUrl: "https://api.xochi.fi",
    peerEnvironment: "staging",
    look: "candidate-d",
    solverPin: { erc3009Allowlist: [], permit2Allowlist: [], requirePin: false },
    depositAttestationSigner: "",
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.localStorage.clear();
  clearWalletSession();
});

it("defers inactive Candidate D surfaces and preserves them after first selection", async () => {
  vi.stubGlobal("fetch", apiStub({}));
  await renderTrade(<Trade look={FULL_LOOK} />);

  const transferTab = screen.getByRole("tab", { name: "Transfer" });
  const transferPanel = document.getElementById(transferTab.getAttribute("aria-controls") ?? "");
  expect(transferPanel).not.toBeNull();
  expect(transferPanel?.hasAttribute("hidden")).toBe(true);
  expect(transferPanel?.querySelector('form[aria-label="Send"]')).toBeNull();
  expect(document.querySelector('.launch-txlog[aria-label="Transaction log"]')).toBeNull();

  fireEvent.click(transferTab);
  if (!transferPanel) throw new Error("Transfer panel missing");
  const recipient = await within(transferPanel).findByLabelText<HTMLInputElement>("To");
  fireEvent.change(recipient, { target: { value: "alice.eth" } });

  fireEvent.click(screen.getByRole("tab", { name: "Activity" }));
  await waitFor(() =>
    expect(document.querySelector('.launch-txlog[aria-label="Transaction log"]')).not.toBeNull(),
  );
  fireEvent.click(transferTab);
  expect((await within(transferPanel).findByLabelText<HTMLInputElement>("To")).value).toBe(
    "alice.eth",
  );
});

it("mounts a surface in the same commit that first shows its panel", async () => {
  vi.stubGlobal("fetch", apiStub({}));
  // At every commit, a visible Transfer panel must already hold its form:
  // never one frame of an empty tabpanel on the first visit.
  const emptyVisibleCommits: number[] = [];
  let commits = 0;
  const inspect = () => {
    commits += 1;
    const tab = document.querySelector<HTMLElement>('[role="tab"][aria-controls$="panel-send"]');
    const panel = tab && document.getElementById(tab.getAttribute("aria-controls") ?? "");
    if (panel && !panel.hasAttribute("hidden") && !panel.querySelector('form[aria-label="Send"]'))
      emptyVisibleCommits.push(commits);
  };
  await renderTrade(
    <Profiler id="trade" onRender={inspect}>
      <Trade look={FULL_LOOK} />
    </Profiler>,
  );
  fireEvent.click(screen.getByRole("tab", { name: "Transfer" }));
  expect(screen.getByRole("form", { name: "Send" })).toBeTruthy();
  expect(emptyVisibleCommits).toEqual([]);
});
