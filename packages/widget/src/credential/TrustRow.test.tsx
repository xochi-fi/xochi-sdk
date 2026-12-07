// @vitest-environment jsdom
/**
 * The Trust row button and picker from the hook's plain state: each row
 * state's name, glyph and tail (never colour alone), the official marks and
 * the "test" tag, the picker with no proof (proof choice, rules, providers
 * unmarked, Prove) and with a proof (receipt, recorded rows, Renew turning
 * primary while expiring), and the picker as a modal (focus stays inside,
 * Escape returns).
 */

import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import DEPLOYMENT from "../../../sdk/test/fixtures/erc8262-deployment-84532.anvil.json";
import type { CredentialStatus } from "./flow.js";
import type { ReceiptRecord } from "./receipt.js";
import { parseCredentialProofSettings } from "./settings.js";
import { TrustPicker, TrustRowButton, shortAddress } from "./TrustRow.js";
import { pickTrust, trustRowView } from "./trustRowState.js";
import type { CredentialProofState, ProofChoice } from "./useCredentialProof.js";

afterEach(cleanup);

const HOLDER = "0x7a3F00000000000000000000000000000000Bc21";
const HASH = `0x${"ab".repeat(32)}` as const;
const TX = `0x${"cd".repeat(32)}` as const;
const NOW_S = 1_800_000_000;
const NOW_MS = NOW_S * 1000;

const settings = parseCredentialProofSettings(
  {
    live: true,
    chainId: 84532,
    rpcUrl: "https://sepolia.base.org",
    issuerUrl: "https://issuer.example.test/",
    deployment: DEPLOYMENT,
    proofTypes: [4, 9],
    jurisdictionIds: [0, 1],
    panelStyle: "candidate-d",
    providerNames: {
      "84532": {
        "1": { catalog: "human-passport", testSigner: true },
        "2": { catalog: "zkpassport", testSigner: true },
        "3": { catalog: "chainalysis", testSigner: true },
      },
    },
  },
  { staging: true },
);

const record: ReceiptRecord = { proofType: 9, txHash: TX, signers: [1n, 2n], thresholdM: 2 };

const valid = (left: number): CredentialStatus => ({
  state: "valid",
  recordedAt: NOW_S - 6 * 3600,
  expiresAt: NOW_S + left,
  publicInputsHash: HASH,
  proofHash: HASH,
  renewDue: left < 7200,
});

function state(change: Partial<CredentialProofState> = {}): CredentialProofState {
  return {
    holder: HOLDER,
    refused: false,
    status: { state: "none" },
    statusError: null,
    phase: "idle",
    phaseStartedMs: NOW_MS,
    error: null,
    refusal: null,
    retryAtMs: null,
    waiting: false,
    nowMs: NOW_MS,
    lastProveMs: null,
    checkedAt: NOW_S,
    checkedAtMs: NOW_MS,
    refreshing: false,
    prove: async () => undefined,
    refresh: () => undefined,
    pending: null,
    answerSubmit: () => undefined,
    unsent: null,
    lastCredential: null,
    lastSignals: null,
    record: null,
    recordError: false,
    retryRecord: () => undefined,
    ...change,
  };
}

const row = (hook: CredentialProofState) =>
  trustRowView({
    pick: pickTrust(
      [
        {
          proofType: 9,
          jurisdictionId: 1,
          status: hook.status,
          checkedAt: hook.checkedAt,
          checkedAtMs: hook.checkedAtMs,
          failed: false,
        },
      ],
      NOW_MS,
      60_000,
    ),
    record: hook.record,
    providers: settings.providers,
    tier: { tier: null, fee: null },
    network: "Base Sepolia",
  });

function Picker({
  hook,
  choice,
  unlocks = null,
  onBack = () => undefined,
}: {
  hook: CredentialProofState;
  choice?: ProofChoice;
  unlocks?: readonly string[] | null;
  onBack?: () => void;
}) {
  return (
    <TrustPicker
      settings={settings}
      choice={choice ?? { proofType: 9, jurisdictionId: 1 }}
      onChoice={() => undefined}
      state={hook}
      nowMs={NOW_MS}
      holder={HOLDER}
      unlocks={unlocks}
      trustEconomicsLive
      onBack={onBack}
      inline
    />
  );
}

describe("Trust row button", () => {
  it("names a valid proof, shows the signers' marks and a testnet tag", () => {
    const { container } = render(
      <TrustRowButton
        view={row(state({ status: valid(18 * 3600), record }))}
        onOpen={() => undefined}
      />,
    );
    const button = screen.getByRole("button");
    expect(button.getAttribute("data-state")).toBe("valid");
    expect(button.getAttribute("aria-label")).toBe(
      "Trust: Proven, 18h 0m left, by Human Passport, ZKPassport (test signers), Base Sepolia",
    );
    expect(container.querySelectorAll(".trust-badge img")).toHaveLength(2);
    expect(container.querySelector(".trust-row__testnet")?.textContent).toBe("testnet");
    // The check is drawn in the stamp, not only its colour.
    expect(container.querySelector(".trust-stamp path[d='m9 14 2 2 4-4']")).not.toBeNull();
    // The tooltip is for pointers only: the label already says it all.
    expect(button.getAttribute("data-tip-focus")).toBe("off");
  });

  it("shows the time left as text while expiring", () => {
    render(
      <TrustRowButton
        view={row(state({ status: valid(3600 + 12 * 60), record }))}
        onOpen={() => undefined}
      />,
    );
    const button = screen.getByRole("button");
    expect(button.getAttribute("data-state")).toBe("expiring");
    expect(button.textContent).toBe("Trust:Proventestnet1h 12m");
    expect(button.getAttribute("data-tip")).toBe(
      "Proof ends in 1h 12m · click to renew\nby Human Passport, ZKPassport (test signers) · Base Sepolia",
    );
  });

  it("offers Prove without a proof, with no tier or fee", () => {
    let opened = false;
    render(<TrustRowButton view={row(state())} onOpen={() => (opened = true)} />);
    const button = screen.getByRole("button", {
      name: "Trust: no proof on Base Sepolia, open to prove",
    });
    expect(button.textContent).toBe("Trust:Prove");
    fireEvent.click(button);
    expect(opened).toBe(true);
  });
});

describe("Trust picker, no proof", () => {
  it("shows the choice, rules and the providers unmarked, each with its mark", () => {
    const { container } = render(<Picker hook={state()} />);
    const dialog = screen.getByRole("dialog", { name: "Trust · From" });
    expect(within(dialog).getByText(shortAddress(HOLDER))).toBeTruthy();
    expect(container.querySelector(".trust-strip")?.textContent).toBe("No proof");
    const proof = screen.getByRole("group", { name: "Proof" });
    expect(
      within(proof).getByRole("button", { name: "2 of 3 signed" }).getAttribute("aria-pressed"),
    ).toBe("true");
    expect(screen.getByRole("combobox", { name: "Rules" })).toBeTruthy();
    expect(screen.getByText("The issuer picks 2 of these when you prove.")).toBeTruthy();
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.queryByRole("button", { name: "change" })).toBeNull();
    const rows = Array.from(container.querySelectorAll(".trust-provider"));
    expect(rows.map((item) => item.getAttribute("data-mark"))).toEqual(["none", "none", "none"]);
    expect(container.querySelectorAll(".trust-provider .trust-badge img")).toHaveLength(3);
    expect(screen.getAllByText("test signer")).toHaveLength(3);
    // One line per provider: the caption is the row's tip and its screen-reader text.
    const first = container.querySelector(".trust-provider__row");
    expect(first?.getAttribute("data-tip")).toBe("KYC, humanity score, clean hands");
    expect(first?.getAttribute("data-tip-touch")).toBe("on");
    expect(first?.querySelector(".sr-only")?.textContent).toBe(
      ": KYC, humanity score, clean hands",
    );
    expect(container.querySelector(".trust-provider__caption")).toBeNull();
    expect(screen.getByRole("button", { name: "Prove" })).toBeTruthy();
    expect(
      screen.getByText("Next: confirm one public, permanent record on Base Sepolia."),
    ).toBeTruthy();
  });

  it("names the tier only when the server does", () => {
    const { container } = render(<Picker hook={state()} unlocks={["Verified fee 0.15%"]} />);
    expect(container.querySelector(".trust-strip")?.textContent).toBe(
      "No proof · unlocks Verified, 0.15% fee",
    );
    expect(screen.getByRole("button", { name: "Prove · unlocks Verified" })).toBeTruthy();
  });

  it("says provider for a 0x04 record and opens what it reveals, jurisdiction included", () => {
    render(<Picker hook={state()} choice={{ proofType: 4, jurisdictionId: 1 }} />);
    expect(
      screen.getByText("Record: wallet and provider public, credential private."),
    ).toBeTruthy();
    expect(screen.getByText("The issuer picks 1 of these when you prove.")).toBeTruthy();
    const toggle = screen.getByRole("button", { name: "what it reveals" });
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("wallet, provider, type, root, rules, time")).toBeTruthy();
  });

  it("keeps focus inside and returns on Escape", () => {
    let back = 0;
    render(<Picker hook={state()} onBack={() => (back += 1)} />);
    const dialog = screen.getByRole("dialog");
    const first = screen.getByRole("button", { name: "Back" });
    const last = screen.getByRole("button", { name: "Prove" });
    last.focus();
    fireEvent.keyDown(dialog, { key: "Tab" });
    expect(document.activeElement).toBe(first);
    first.focus();
    fireEvent.keyDown(dialog, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(last);
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(back).toBe(1);
  });
});

describe("Trust picker, as a modal", () => {
  it("brings focus that leaves the dialog back to Back", () => {
    const outside = document.createElement("button");
    document.body.append(outside);
    render(
      <TrustPicker
        settings={settings}
        choice={{ proofType: 9, jurisdictionId: 1 }}
        onChoice={() => undefined}
        state={state()}
        nowMs={NOW_MS}
        holder={HOLDER}
        onBack={() => undefined}
      />,
    );
    const back = screen.getByRole("button", { name: "Back" });
    expect(document.activeElement).toBe(back);
    // A Tab from <body> (the focused Prove disabled itself) lands outside.
    outside.focus();
    expect(document.activeElement).toBe(back);
    outside.remove();
  });
});

describe("Trust picker, with a proof", () => {
  it("shows the receipt and who recorded it, with an outlined Renew", () => {
    const { container } = render(
      <Picker hook={state({ status: valid(18 * 3600 + 22 * 60), record })} />,
    );
    expect(container.querySelector(".trust-strip__state")?.textContent).toBe(
      "Proven · 18h 22m left",
    );
    expect(screen.getAllByText("recorded 6h ago")).toHaveLength(2);
    expect(screen.getByText("not used")).toBeTruthy();
    // "By" says test signer once, and no M of N (Proven says it).
    expect(screen.getByText("Human Passport, ZKPassport (test signers)")).toBeTruthy();
    expect(screen.getByText("wallet, providers, signer count, rules, time")).toBeTruthy();
    const renew = screen.getByRole("button", { name: "Renew" });
    expect(renew.className).toBe("trust-button");
    expect(screen.getByText("Renewing adds a new record; the old one stays.")).toBeTruthy();
  });

  it("marks no provider row until the record is read", () => {
    const { container } = render(<Picker hook={state({ status: valid(18 * 3600) })} />);
    const rows = Array.from(container.querySelectorAll(".trust-provider"));
    expect(rows.map((item) => item.getAttribute("data-mark"))).toEqual(["none", "none", "none"]);
  });

  it("makes Renew the primary action while expiring", () => {
    render(<Picker hook={state({ status: valid(3600), record })} />);
    expect(screen.getByRole("button", { name: "Renew" }).className).toBe(
      "trust-button trust-button--primary",
    );
  });

  it("checks again after a failed read instead of showing the old proof", () => {
    const { container } = render(
      <Picker hook={state({ status: valid(18 * 3600), record, statusError: "RPC down" })} />,
    );
    expect(container.querySelector(".trust-strip")?.textContent).toContain(
      "Could not read your proof",
    );
    expect(screen.getByRole("button", { name: "check again" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Renew" })).toBeNull();
  });
});
