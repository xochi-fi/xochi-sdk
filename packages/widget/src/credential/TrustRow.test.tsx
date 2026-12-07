// @vitest-environment jsdom
/**
 * The Trust row button and picker from the hook's plain state: each row
 * state's name, glyph and tail (never colour alone), the picker with no
 * proof (proof choice, rules, providers marked test signer, Prove) and with a
 * proof (receipt, signed rows, Renew turning primary while expiring).
 */

import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import DEPLOYMENT from "../../../sdk/test/fixtures/erc8262-deployment-84532.anvil.json";
import type { CredentialStatus } from "./flow.js";
import type { ReceiptRecord } from "./receipt.js";
import { parseCredentialProofSettings } from "./settings.js";
import { TrustPicker, TrustRowButton, shortAddress } from "./TrustRow.js";
import { trustRowView } from "./trustRowState.js";
import type { CredentialProofState, ProofChoice } from "./useCredentialProof.js";

afterEach(cleanup);

const HOLDER = "0x7a3F00000000000000000000000000000000Bc21";
const HASH = `0x${"ab".repeat(32)}` as const;
const TX = `0x${"cd".repeat(32)}` as const;
const NOW_S = 1_800_000_000;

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
    phaseStartedMs: NOW_S * 1000,
    error: null,
    refusal: null,
    retryAtMs: null,
    waiting: false,
    nowMs: NOW_S * 1000,
    lastProveMs: null,
    checkedAt: NOW_S,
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

const row = (hook: CredentialProofState, feesLive = true) =>
  trustRowView({
    status: hook.status ?? null,
    record: hook.record,
    checkedAt: hook.checkedAt,
    providers: settings.providers,
    feesLive,
  });

function Picker({ hook, choice }: { hook: CredentialProofState; choice?: ProofChoice }) {
  return (
    <TrustPicker
      settings={settings}
      choice={choice ?? { proofType: 9, jurisdictionId: 1 }}
      onChoice={() => undefined}
      state={hook}
      nowMs={NOW_S * 1000}
      holder={HOLDER}
      trustEconomicsLive
      onBack={() => undefined}
      inline
    />
  );
}

describe("Trust row button", () => {
  it("names a valid proof and badges its signers", () => {
    const { container } = render(
      <TrustRowButton
        view={row(state({ status: valid(18 * 3600), record }))}
        onOpen={() => undefined}
      />,
    );
    const button = screen.getByRole("button");
    expect(button.getAttribute("data-state")).toBe("valid");
    expect(button.getAttribute("aria-label")).toBe(
      "Trust: Verified, 18h 0m left, by Human Passport (test signer), ZKPassport (test signer)",
    );
    expect(container.querySelectorAll(".trust-badge")).toHaveLength(2);
    // The check is drawn in the stamp, not only its colour.
    expect(container.querySelector(".trust-stamp path[d='m9 14 2 2 4-4']")).not.toBeNull();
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
    expect(button.textContent).toBe("Trust:VerifiedHZ1h 12m");
    expect(button.getAttribute("data-tip")).toBe("Verified ends in 1h 12m · click to renew");
  });

  it("offers Prove without a proof", () => {
    let opened = false;
    render(<TrustRowButton view={row(state())} onOpen={() => (opened = true)} />);
    const button = screen.getByRole("button", { name: "Trust: Standard, no proof, open to prove" });
    expect(button.textContent).toBe("Trust:Standard· Prove");
    fireEvent.click(button);
    expect(opened).toBe(true);
  });
});

describe("Trust picker, no proof", () => {
  it("shows the tier, the proof choice, rules and Xochi's pick (US: 2), marked test signer", () => {
    const { container } = render(<Picker hook={state()} />);
    const dialog = screen.getByRole("dialog", { name: "Trust · From" });
    expect(within(dialog).getByText(shortAddress(HOLDER))).toBeTruthy();
    expect(container.querySelector(".trust-strip")?.textContent).toBe(
      "○ No proof · Standard tier, 0.22% fee",
    );
    const proof = screen.getByRole("group", { name: "Proof" });
    expect(
      within(proof).getByRole("button", { name: "2 of 3 signed" }).getAttribute("aria-pressed"),
    ).toBe("true");
    expect(screen.getByRole("combobox", { name: "Rules" })).toBeTruthy();
    const boxes = screen.getAllByRole("checkbox") as HTMLInputElement[];
    expect(boxes.map((box) => box.checked)).toEqual([true, true, false]);
    expect(boxes.every((box) => box.disabled)).toBe(true);
    expect(container.querySelector(".trust-pick")?.textContent).toBe("Xochi picks 2 · change");
    expect(screen.getAllByText("test signer")).toHaveLength(3);
    expect(screen.getByText("KYC, humanity score, clean hands")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Prove · unlocks Verified" })).toBeTruthy();
    expect(
      screen.getByText("Next: confirm one public, permanent record on Base Sepolia."),
    ).toBeTruthy();
  });

  it("opens what the record reveals", () => {
    render(<Picker hook={state()} />);
    const toggle = screen.getByRole("button", { name: "what it reveals" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("wallet, providers, M, time")).toBeTruthy();
  });
});

describe("Trust picker, with a proof", () => {
  it("shows the receipt and who signed, with an outlined Renew", () => {
    const { container } = render(
      <Picker hook={state({ status: valid(18 * 3600 + 22 * 60), record })} />,
    );
    expect(container.querySelector(".trust-strip__state")?.textContent).toBe(
      "✓ Verified · 18h 22m left",
    );
    const grid = container.querySelector("dl.trust-receipt");
    expect(grid?.textContent).toContain("UnlocksVerified · 0.15% fee");
    expect(screen.getAllByText("✓ signed 6h ago")).toHaveLength(2);
    expect(screen.getByText("not used")).toBeTruthy();
    const renew = screen.getByRole("button", { name: "Renew" });
    expect(renew.className).toBe("trust-button");
    expect(screen.getByText("Renewing adds a new record; the old one stays.")).toBeTruthy();
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  it("makes Renew the primary action while expiring", () => {
    render(<Picker hook={state({ status: valid(3600), record })} />);
    expect(screen.getByRole("button", { name: "Renew" }).className).toBe(
      "trust-button trust-button--primary",
    );
  });
});
