// @vitest-environment jsdom
/**
 * The credential section's layout, from the hook's state (`CredentialProofView`):
 * the chain chip, the fixed proof choice, the receipt and its record line, the
 * confirm step, and the refusal tones. Settings are parsed from an address
 * file ERC-8262's own scripts wrote; the state is the hook's plain shape.
 */

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { baseSepolia } from "viem/chains";
import { afterEach, describe, expect, it, vi } from "vitest";

import DEPLOYMENT from "../../../sdk/test/fixtures/erc8262-deployment-84532.anvil.json";
import { CredentialProofView, formatRetry } from "./CredentialProofPanel.js";
import { TEST_CREDENTIAL_ATTRIBUTE, type CredentialRefusal } from "./request.js";
import { forChain, parseCredentialProofSettings } from "./settings.js";
import type { CredentialProofState, ProofChoice } from "./useCredentialProof.js";
import type { WidgetLook } from "../look.js";

afterEach(cleanup);

const HOLDER = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
const TX = `0x6055${"0".repeat(56)}22f5` as const;
const HASH = `0x${"ab".repeat(32)}` as const;
const NOW_S = 1_800_000_000;
const NOW_MS = NOW_S * 1000;

const settings = (change: Record<string, unknown> = {}) =>
  parseCredentialProofSettings({
    live: true,
    chainId: 84532,
    rpcUrl: "https://sepolia.base.org",
    issuerUrl: "https://issuer.example.test/",
    deployment: DEPLOYMENT,
    ...change,
  });

const VALID = {
  state: "valid",
  recordedAt: NOW_S - 60,
  expiresAt: NOW_S - 60 + 86_400,
  publicInputsHash: HASH,
  proofHash: HASH,
  renewDue: false,
} as const;

function state(change: Partial<CredentialProofState> = {}): CredentialProofState {
  return {
    holder: HOLDER,
    refused: false,
    status: VALID,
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
    checkedAtMs: NOW_S * 1000,
    refreshing: false,
    prove: async () => ({ kind: "skipped" }),
    refresh: () => undefined,
    pending: null,
    answerSubmit: () => undefined,
    unsent: null,
    lastCredential: null,
    lastSignals: null,
    record: {
      proofType: 4,
      txHash: TX,
      providerId: 1n,
      credentialType: 1,
      credentialRoot: HASH,
    },
    recordError: false,
    retryRecord: () => undefined,
    refusalAt: () => ({ refusal: null, retryAtMs: null, waiting: false }),
    ...change,
  };
}

function View({
  hook,
  config = settings(),
  initial,
  look,
}: {
  hook: CredentialProofState;
  config?: ReturnType<typeof settings>;
  initial?: ProofChoice;
  look?: WidgetLook;
}) {
  const [choice, setChoice] = useState<ProofChoice>(
    initial ?? { proofType: config.proofTypes[0] ?? 4, jurisdictionId: config.jurisdictionId },
  );
  const [chainId, setChainId] = useState<number>(config.chainId);
  return (
    <CredentialProofView
      settings={forChain(config, chainId)}
      choice={choice}
      onChoice={setChoice}
      onChain={setChainId}
      state={hook}
      nowMs={NOW_MS}
      chain={baseSepolia}
      look={look}
    />
  );
}

const refusal = (code: CredentialRefusal["code"]): CredentialRefusal => ({
  status: 429,
  code,
  rawCode: null,
  message: "",
  retryAfterSeconds: null,
});

describe("header and receipt", () => {
  it("titles the section Credential with the chain as a chip, not a tag row", () => {
    const { container } = render(<View hook={state()} />);
    expect(container.querySelector(".section-title")?.textContent).toBe("Credential");
    const chip = container.querySelector(".credential-proof-chip");
    expect(chip?.textContent).toBe("Base Sepolia testnetBase Sepolia");
    expect(chip?.getAttribute("title")).toBe("Base Sepolia testnet");
    expect(container.querySelector(".credential-proof-tags")).toBeNull();
  });

  it("puts one record line under the receipt that opens the card", () => {
    const { container } = render(<View hook={state()} />);
    expect(container.querySelector(".credential-receipt-line")?.textContent).toBe(
      "[ok]Test (no KYC)\u00a0- Provider 123h 59m",
    );
    const open = screen.getByRole("button", { name: /^what it reveals/ });
    expect(container.querySelector("dl")).toBeNull();
    fireEvent.click(open);
    expect(container.querySelector("dl")).not.toBeNull();
  });

  it("drops the Proved in N s note once the receipt is [ok]", () => {
    const { container, rerender } = render(<View hook={state({ lastProveMs: 4_100 })} />);
    expect(container.textContent).not.toContain("Proved in");
    rerender(<View hook={state({ lastProveMs: 4_100, status: { state: "none" } })} />);
    expect(container.textContent).toContain("Proved in 4.1 s on this device.");
  });
});

describe("proof choice", () => {
  const both = settings({ proofTypes: [4, 9], jurisdictionIds: [0, 1] });

  it("is a segmented control with fixed labels and the jurisdiction as a chip menu", () => {
    render(<View hook={state()} config={both} />);
    const group = screen.getByRole("group", { name: "Proof" });
    const credential = within(group).getByRole("button", { name: "Credential" });
    const compliance = within(group).getByRole("button", { name: /^Compliance 2 of 3/ });
    expect(credential.getAttribute("aria-pressed")).toBe("true");
    expect(compliance.getAttribute("aria-pressed")).toBe("false");
    // WCAG 2.5.3: the name is the visible text, wide or narrow; no aria-label hides it.
    expect(compliance.hasAttribute("aria-label")).toBe(false);
    expect(compliance.textContent).toBe("Compliance 2 of 3Compliance 2/3");
    const jurisdiction = within(group).getByRole("combobox", { name: "Jurisdiction" });
    // EU's floor is 1, US's 2: the label stays "2 of 3" either way.
    fireEvent.change(jurisdiction, { target: { value: "1" } });
    expect(within(group).getByRole("button", { name: /^Compliance 2 of 3/ })).toBeTruthy();
    fireEvent.click(compliance);
    expect(compliance.getAttribute("aria-pressed")).toBe("true");
  });

  it("shows the chosen jurisdiction's own M of N in the card", () => {
    const { container } = render(
      <View
        hook={state({ record: null })}
        config={both}
        initial={{ proofType: 9, jurisdictionId: 0 }}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /^what it reveals/ }));
    expect(container.querySelector("dl")?.textContent).toContain("1 of 3: risk under EU threshold");
  });

  it("turns the chain chip into a menu when both testnets are set", () => {
    const twoChains = parseCredentialProofSettings({
      live: true,
      chains: [
        {
          chainId: 84532,
          rpcUrl: "https://sepolia.base.org",
          issuerUrl: "https://issuer.example.test/",
          deployment: DEPLOYMENT,
        },
        {
          chainId: 11155111,
          rpcUrl: "https://ethereum-sepolia-rpc.publicnode.com",
          issuerUrl: "https://issuer-sepolia.example.test/",
        },
      ],
    });
    const { container } = render(<View hook={state()} config={twoChains} />);
    // One proof, one jurisdiction: still no proof row, and no static chip.
    expect(screen.queryByRole("group", { name: "Proof" })).toBeNull();
    expect(container.querySelector(".credential-proof-chip")).toBeNull();
    const network = screen.getByRole("combobox", { name: "Network" });
    expect(container.querySelector(".section-header")?.contains(network)).toBe(true);
    expect([...network.querySelectorAll("option")].map((o) => o.textContent)).toEqual([
      "Base Sepolia testnet",
      "Ethereum Sepolia testnet",
    ]);
    fireEvent.change(network, { target: { value: "11155111" } });
    expect((network as HTMLSelectElement).value).toBe("11155111");
    expect(network.getAttribute("title")).toBe("Ethereum Sepolia testnet");
  });

  it("locks the chain while busy", () => {
    const twoChains = parseCredentialProofSettings({
      live: true,
      chains: [
        { chainId: 84532, rpcUrl: "https://sepolia.base.org", issuerUrl: "https://i.test/" },
        { chainId: 11155111, rpcUrl: "https://rpc.sepolia.test/", issuerUrl: "https://j.test/" },
      ],
    });
    render(<View hook={state({ phase: "proving" })} config={twoChains} />);
    expect((screen.getByRole("combobox", { name: "Network" }) as HTMLSelectElement).disabled).toBe(
      true,
    );
  });

  it("shows no choice with one proof and one jurisdiction", () => {
    render(<View hook={state()} />);
    expect(screen.queryByRole("group", { name: "Proof" })).toBeNull();
  });
});

describe("renew", () => {
  it("is offered while the proof is valid, quiet until the renew window", () => {
    const { container, rerender } = render(<View hook={state()} />);
    const quiet = screen.getByRole("button", { name: "Renew" });
    expect(quiet.classList.contains("btn--secondary")).toBe(true);
    rerender(<View hook={state({ status: { ...VALID, renewDue: true } })} />);
    expect(screen.getByRole("button", { name: "Renew" }).classList.contains("btn--primary")).toBe(
      true,
    );
    // One Renew, never a second inside the card.
    fireEvent.click(screen.getByRole("button", { name: /^what it reveals/ }));
    expect(container.querySelector("dl")?.textContent).not.toMatch(/renew/i);
    expect(screen.getAllByRole("button", { name: /renew/i })).toHaveLength(1);
  });

  it("runs the same prove and confirm step", () => {
    const calls: string[] = [];
    render(
      <View
        hook={state({
          prove: async () => {
            calls.push("prove");
            return { kind: "skipped" };
          },
        })}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Renew" }));
    expect(calls).toEqual(["prove"]);
  });
});

describe("confirm step", () => {
  const pending = {
    proofType: 4 as const,
    proofTimestamp: NOW_S,
    sendBy: NOW_S + 2_400,
    credential: {
      providerId: 1n,
      submitter: HOLDER as `0x${string}`,
      credentialType: 1,
      credentialAttribute: BigInt(TEST_CREDENTIAL_ATTRIBUTE),
      expiryTimestamp: 0n,
      credentialRoot: HASH,
      merkleIndex: 0n,
      merklePath: [] as `0x${string}`[],
    },
  };

  it("puts a failed send's reason above Send proof, not under the timer", () => {
    render(
      <View
        hook={state({
          phase: "confirming",
          pending,
          error: "Not enough ETH on Base Sepolia to pay the gas. Add some, then send again.",
        })}
      />,
    );
    // Once, inside the confirm's actions, right above Send proof which retries it.
    const shown = screen.getAllByText(/^Not enough ETH on Base Sepolia/);
    expect(shown).toHaveLength(1);
    const alert = screen.getByRole("alert");
    expect(alert).toBe(shown[0]);
    expect(alert.parentElement?.classList.contains("credential-proof-actions")).toBe(true);
    const send = screen.getByRole("button", { name: "Send proof" });
    expect(alert.nextElementSibling).toBe(send);
  });

  it("collapses the receipt card and hides the record line while confirming", () => {
    const { container, rerender } = render(<View hook={state()} />);
    fireEvent.click(screen.getByRole("button", { name: /^what it reveals/ }));
    expect(container.querySelector("dl")).not.toBeNull();
    rerender(<View hook={state({ phase: "confirming", pending })} />);
    expect(container.querySelector("dl")).toBeNull();
    expect(screen.queryByRole("button", { name: /^what it reveals/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Send proof" })).toBeTruthy();
    expect(container.querySelector(".credential-proof-later")?.textContent).toMatch(
      /^Not now · send by /,
    );
    // The card stays closed after the confirm ends, until opened again.
    rerender(<View hook={state()} />);
    expect(container.querySelector("dl")).toBeNull();
  });

  it("names the provider from config and says a renewal keeps the old record", () => {
    const { container, rerender } = render(
      <View
        hook={state({ phase: "confirming", pending })}
        config={settings({ providerNames: { "84532": { "1": "Xochi test issuer" } } })}
      />,
    );
    const notice = () => container.querySelector(".credential-proof-notice")?.textContent ?? "";
    expect(notice()).toContain("New permanent record on Base Sepolia testnet; costs gas.");
    expect(notice()).toContain("Xochi test issuer #1");
    rerender(
      <View
        hook={state({ phase: "confirming", pending, status: { state: "none" } })}
        config={settings()}
      />,
    );
    expect(notice()).toContain("Permanent public record on Base Sepolia testnet; costs gas.");
    expect(notice()).toContain(", Provider 1, ");
    // The Renew action waits while the confirm is open.
    expect(screen.queryByRole("button", { name: "Renew" })).toBeNull();
  });
});

describe("refusal tones", () => {
  const none = { status: { state: "none" } as const, record: null };

  it("is yellow for a wait, with the retry time in the disabled action", () => {
    const retryAtMs = NOW_MS + 30 * 60_000;
    const { container } = render(
      <View
        hook={state({
          ...none,
          refusal: refusal("RATE_LIMITED_HOLDER"),
          retryAtMs,
          waiting: true,
        })}
      />,
    );
    const box = container.querySelector(".credential-proof-refusal-box");
    expect(box?.getAttribute("data-tone")).toBe("wait");
    expect(box?.getAttribute("role")).toBe("status");
    const action = container.querySelector<HTMLButtonElement>(".credential-proof-action");
    expect(action?.disabled).toBe(true);
    expect(action?.textContent).toMatch(/^Prove credential after \S/);
    // The time is in the sentence too, readable outside the disabled button.
    expect(box?.textContent).toMatch(/^Too many requests for this wallet; try again after \S/);
    expect(box?.textContent).toContain("Rate limit · RATE_LIMITED_HOLDER · HTTP 429");
    const details = box?.querySelector("summary");
    expect(details?.getAttribute("aria-label")).toBe("Details");
    expect(details?.textContent).toBe("");
    expect(details?.querySelector("svg")).not.toBeNull();
  });

  it("keeps the dated action while the daily-limit sentence says tomorrow", () => {
    const retryAtMs = NOW_MS + 30 * 3_600_000;
    const { container } = render(
      <View
        hook={state({
          ...none,
          refusal: refusal("RATE_LIMITED_IP_DAILY_NEW_HOLDER"),
          retryAtMs,
          waiting: true,
        })}
      />,
    );
    const action = container.querySelector(".credential-proof-action");
    const dated = formatRetry(Math.ceil(retryAtMs / 60_000) * 60, NOW_MS);
    expect(dated).toMatch(/[A-Za-z]{3} \d{1,2}/);
    expect(action?.textContent).toBe(`Prove credential after ${dated}`);
    expect(action?.classList.contains("credential-proof-action--wait")).toBe(true);
    expect(container.querySelector(".credential-proof-refusal")?.textContent).toContain(
      "Daily limit reached on your network. Try again tomorrow.",
    );
  });

  it("keeps a retry later today to the clock alone", () => {
    const today = new Date(NOW_MS);
    today.setHours(23, 30, 0, 0);
    const morning = new Date(NOW_MS);
    morning.setHours(1, 0, 0, 0);
    expect(formatRetry(today.getTime() / 1000, morning.getTime())).not.toMatch(/[A-Za-z]{3} \d/);
    expect(formatRetry(today.getTime() / 1000 + 86_400, morning.getTime())).toMatch(
      /[A-Za-z]{3} \d/,
    );
  });

  it("keeps the action once the wait is over, labelled as usual", () => {
    const { container } = render(
      <View
        hook={state({
          ...none,
          refusal: refusal("RATE_LIMITED_HOLDER"),
          retryAtMs: NOW_MS - 1,
          waiting: false,
        })}
      />,
    );
    const action = container.querySelector<HTMLButtonElement>(".credential-proof-action");
    expect(action?.disabled).toBe(false);
    expect(action?.textContent).toBe("Prove credential");
  });

  it("is red only for a hard refusal, and hides the action", () => {
    const { container } = render(
      <View hook={state({ ...none, refusal: refusal("ORIGIN_NOT_ALLOWED") })} />,
    );
    const box = container.querySelector(".credential-proof-refusal-box");
    expect(box?.getAttribute("data-tone")).toBe("hard");
    expect(box?.getAttribute("role")).toBe("alert");
    expect(container.querySelector(".credential-proof-action")).toBeNull();
  });
});

describe("panel style", () => {
  const pending = {
    proofType: 4 as const,
    proofTimestamp: NOW_S,
    sendBy: NOW_S + 2_400,
    credential: {
      providerId: 1n,
      submitter: HOLDER as `0x${string}`,
      credentialType: 1,
      credentialAttribute: BigInt(TEST_CREDENTIAL_ATTRIBUTE),
      expiryTimestamp: 0n,
      credentialRoot: HASH,
      merkleIndex: 0n,
      merklePath: [] as `0x${string}`[],
    },
  };

  it("leaves the classic section unmarked, its reveal list closed", () => {
    const { container } = render(<View hook={state({ phase: "confirming", pending })} />);
    expect(container.querySelector("section")?.hasAttribute("data-style")).toBe(false);
    expect(container.querySelector("details")).not.toBeNull();
    expect(container.querySelector("details")?.open).toBe(false);
  });

  it("marks the Candidate D section and opens the confirm step's reveal list", () => {
    // The look itself is gated to staging builds in configureWidget (look.test.ts).
    const config = parseCredentialProofSettings({
      live: true,
      chainId: 84532,
      rpcUrl: "https://sepolia.base.org",
      issuerUrl: "https://issuer.example.test/",
      deployment: DEPLOYMENT,
    });
    const { container } = render(
      <View hook={state({ phase: "confirming", pending })} config={config} look="candidate-d" />,
    );
    expect(container.querySelector("section")?.getAttribute("data-style")).toBe("candidate-d");
    expect(container.querySelector("details")?.open).toBe(true);
    // Same behaviour: the confirm step still waits for Send proof.
    expect(screen.getByRole("button", { name: "Send proof" })).toBeTruthy();
  });
});

describe("Candidate D hints", () => {
  const both = () =>
    parseCredentialProofSettings({
      live: true,
      chainId: 84532,
      rpcUrl: "https://sepolia.base.org",
      issuerUrl: "https://issuer.example.test/",
      deployment: DEPLOYMENT,
      proofTypes: [4, 9],
      jurisdictionIds: [0, 1],
    });

  it("keeps native titles and no (i) in the classic look", () => {
    const { container } = render(<View hook={state()} config={both()} />);
    expect(container.querySelector(".credential-proof-chip")?.getAttribute("title")).toBe(
      "Base Sepolia testnet",
    );
    expect(container.querySelector("[data-tip]")).toBeNull();
    expect(container.querySelector(".credential-info")).toBeNull();
  });

  it("uses data-tip, not title, and an (i) note per proof segment", () => {
    const { container } = render(<View hook={state()} config={both()} look="candidate-d" />);
    expect(container.querySelector("[title]")).toBeNull();
    const chip = container.querySelector(".credential-proof-chip");
    expect(chip?.getAttribute("data-tip")).toBe("Base Sepolia testnet");
    expect(chip?.getAttribute("tabindex")).toBe("0");
    const notes = Array.from(container.querySelectorAll(".credential-info"), (el) =>
      el.getAttribute("data-tip"),
    );
    expect(notes).toEqual([
      "One provider's credential, proven on this device",
      "Risk under threshold, signed by 2 of 3 providers",
    ]);
    // The (i) is decorative: the segment's name is still its visible label.
    expect(screen.getByRole("button", { name: "Credential" })).toBeTruthy();
  });

  it("shows a focused segment's note as its description, and hides on Escape", () => {
    const { container } = render(<View hook={state()} config={both()} look="candidate-d" />);
    const segment = screen.getByRole("button", { name: "Credential" });
    // jsdom never matches :focus-visible; a keyboard focus does.
    const matches = segment.matches.bind(segment);
    vi.spyOn(segment, "matches").mockImplementation(
      (selector) => selector === ":focus-visible" || matches(selector),
    );
    fireEvent.focusIn(segment);
    const tip = screen.getByRole("tooltip");
    expect(tip.textContent).toBe("One provider's credential, proven on this device");
    expect(segment.getAttribute("aria-describedby")).toBe(tip.id);
    fireEvent.keyDown(segment, { key: "Escape" });
    expect(screen.queryByRole("tooltip")).toBeNull();
    expect(segment.hasAttribute("aria-describedby")).toBe(false);
    expect(container.querySelector(".credential-tip")).toBeNull();
  });

  it("shows the hovered element's tip after a short delay, never on touch", () => {
    vi.useFakeTimers();
    try {
      const { container } = render(<View hook={state()} config={both()} look="candidate-d" />);
      const chip = container.querySelector(".credential-proof-chip");
      if (chip === null) throw new Error("no chip");
      fireEvent.pointerOver(chip, { pointerType: "touch" });
      act(() => void vi.advanceTimersByTime(400));
      expect(screen.queryByRole("tooltip")).toBeNull();
      fireEvent.pointerOver(chip, { pointerType: "mouse" });
      act(() => void vi.advanceTimersByTime(200));
      expect(screen.queryByRole("tooltip")).toBeNull();
      act(() => void vi.advanceTimersByTime(200));
      expect(screen.getByRole("tooltip").textContent).toBe("Base Sepolia testnet");
      fireEvent.pointerDown(chip);
      expect(screen.queryByRole("tooltip")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});
