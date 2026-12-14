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
import { TrustPicker, TrustRowButton, shortAddress, worldIdForConnector } from "./TrustRow.js";
import { pickTrust, trustRowView } from "./trustRowState.js";
import type { CredentialProofState, CredentialSource, ProofChoice } from "./useCredentialProof.js";
import type { WorldIdConnectState } from "./WorldIdConnect.js";
import { HOST_WALLET_ID } from "../wagmi.js";

afterEach(cleanup);

const HOLDER = "0x7a3F00000000000000000000000000000000Bc21";
const HASH = `0x${"ab".repeat(32)}` as const;
const TX = `0x${"cd".repeat(32)}` as const;
const NOW_S = 1_800_000_000;
const NOW_MS = NOW_S * 1000;

const settings = parseCredentialProofSettings({
  live: true,
  chainId: 84532,
  rpcUrl: "https://sepolia.base.org",
  issuerUrl: "https://issuer.example.test/",
  deployment: DEPLOYMENT,
  proofTypes: [4, 9],
  jurisdictionIds: [0, 1],
  providerNames: {
    "84532": {
      "1": { catalog: "human-passport", testSigner: true },
      "2": { catalog: "zkpassport", testSigner: true },
      "3": { catalog: "world-id", testSigner: true },
    },
  },
});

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
    prove: async () => ({ kind: "skipped" }),
    refresh: () => undefined,
    pending: null,
    answerSubmit: () => undefined,
    unsent: null,
    lastCredential: null,
    lastSignals: null,
    record: null,
    recordError: false,
    retryRecord: () => undefined,
    refusalAt: () => ({ refusal: null, retryAtMs: null, waiting: false }),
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
    scope: null,
    offer: "two",
    saving: null,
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
    const button = screen.getByRole("button", { name: /^Trust:/ });
    expect(button.getAttribute("data-state")).toBe("valid");
    expect(button.getAttribute("aria-label")).toBe(
      "Trust: valid US rules (BSA) attestation, 18 hours left",
    );
    // No provider count or names on the row: the marks say who signed. A
    // held proof is the rules' mark with a check over it, then the word Valid.
    expect(button.textContent).toBe("Trust:Valid");
    expect(container.querySelectorAll(".trust-badge img")).toHaveLength(2);
    expect(container.querySelector(".trust-row__testnet")?.textContent).toBe("testnet");
    expect(container.querySelector(".trust-row__seal img.trust-row__flag")).not.toBeNull();
    expect(container.querySelector(".trust-row__check path")).not.toBeNull();
    // The tooltip is for pointers only: the label already says it all.
    expect(button.getAttribute("data-tip")).toBe("US rules · 18h left");
    expect(button.getAttribute("data-tip-focus")).toBe("off");
  });

  it("makes each mark its own control, its tip the provider's name on hover, focus and tap", () => {
    const opened: string[] = [];
    render(
      <TrustRowButton
        view={row(state({ status: valid(18 * 3600), record }))}
        onOpen={() => opened.push("row")}
        onOpenSigner={(id) => opened.push(id)}
      />,
    );
    const group = screen.getByRole("group", { name: "Signed by" });
    const marks = within(group).getAllByRole("button");
    // Named in full, test signer included.
    expect(marks.map((mark) => mark.textContent)).toEqual([
      "Human Passport, test signer",
      "ZKPassport, test signer",
    ]);
    const tips = marks.map((mark) => mark.querySelector<HTMLElement>("[data-tip]"));
    expect(tips.map((tip) => tip?.getAttribute("data-tip"))).toEqual([
      "Human Passport · test signer",
      "ZKPassport · test signer",
    ]);
    for (const tip of tips) {
      // A tap shows it (touch has no hover).
      expect(tip?.getAttribute("data-tip-touch")).toBe("on");
      // Focus on the button shows it as a hosted tip: shown, not read again.
      expect(tip?.getAttribute("data-tip-host-focus")).toBe("on");
    }
    for (const mark of marks) expect(mark.hasAttribute("data-tip")).toBe(false);
    // A click (Enter and Space click a button) opens the picker on that signer.
    fireEvent.click(marks[1] as HTMLElement);
    expect(opened).toEqual(["2"]);
    // A touch tap shows the tip only.
    fireEvent.pointerDown(marks[0] as HTMLElement, { pointerType: "touch" });
    fireEvent.click(marks[0] as HTMLElement);
    expect(opened).toEqual(["2"]);
    // Without a signer handler a mark still opens the picker.
    cleanup();
    render(
      <TrustRowButton
        view={row(state({ status: valid(18 * 3600), record }))}
        onOpen={() => opened.push("row")}
      />,
    );
    fireEvent.click(screen.getAllByRole("button", { name: /test signer$/ })[0] as HTMLElement);
    expect(opened).toEqual(["2", "row"]);
  });

  it("shows the time left as text while expiring", () => {
    render(
      <TrustRowButton
        view={row(state({ status: valid(3600 + 12 * 60), record }))}
        onOpen={() => undefined}
      />,
    );
    const button = screen.getByRole("button", { name: /^Trust:/ });
    expect(button.getAttribute("data-state")).toBe("expiring");
    // Short on the row, in words in the name.
    expect(button.textContent).toBe("Trust:Valid1h");
    expect(button.getAttribute("aria-label")).toBe(
      "Trust: valid US rules (BSA) attestation, expires in 1 hour 12 minutes, open to renew",
    );
    expect(button.getAttribute("data-tip")).toBe("US rules · 1h 12m left");
  });

  it("offers Prove without a proof, in plain words when no fee is named", () => {
    let opened = false;
    render(<TrustRowButton view={row(state())} onOpen={() => (opened = true)} />);
    const button = screen.getByRole("button", {
      name: "Trust: no proof. Prove: 2 providers check your wallet, 24h. Open to prove",
    });
    expect(button.textContent).toBe("Trust:Prove");
    expect(screen.queryByRole("group", { name: "Signed by" })).toBeNull();
    fireEvent.click(button);
    expect(opened).toBe(true);
  });
});

describe("A provider outside the deployment config (World ID, provider 4)", () => {
  // On the Oracle, never in the address file: named as the signer of its own
  // 0x04 credentials through the catalog, never counted toward an M of N.
  const withWorld = parseCredentialProofSettings({
    live: true,
    chainId: 84532,
    rpcUrl: "https://sepolia.base.org",
    issuerUrl: "https://issuer.example.test/",
    deployment: DEPLOYMENT,
    proofTypes: [4, 9],
    jurisdictionIds: [0, 1],
    providerNames: {
      "84532": {
        "1": { catalog: "human-passport", testSigner: true },
        "2": { catalog: "zkpassport", testSigner: true },
        "3": { catalog: "chainalysis", testSigner: true },
        "4": { catalog: "world-id", testSigner: true },
      },
    },
  });
  const worldRecord: ReceiptRecord = {
    proofType: 4,
    txHash: TX,
    providerId: 4n,
    credentialType: 1,
    credentialRoot: HASH,
  };

  it("shows World ID as the signer of its 0x04 credential", () => {
    const view = trustRowView({
      pick: pickTrust(
        [
          {
            proofType: 4,
            jurisdictionId: 0,
            status: valid(18 * 3600),
            checkedAt: NOW_S,
            checkedAtMs: NOW_MS,
            failed: false,
          },
        ],
        NOW_MS,
        60_000,
      ),
      record: worldRecord,
      providers: withWorld.signers,
      tier: { tier: null, fee: null },
      scope: null,
      offer: "one",
      saving: null,
    });
    expect(view.badges.map((badge) => badge.name)).toEqual(["World ID"]);
    expect(view.by).toBe("World ID (test signer)");
  });

  it("counts only the config's providers in the M of N and the picker", () => {
    const { container } = render(
      <TrustPicker
        settings={withWorld}
        choice={{ proofType: 9, jurisdictionId: 1 }}
        onChoice={() => undefined}
        state={state()}
        nowMs={NOW_MS}
        holder={HOLDER}
        unlocks={null}
        trustEconomicsLive
        onBack={() => undefined}
        inline
      />,
    );
    const proof = screen.getByRole("group", { name: "Proof" });
    expect(within(proof).getByRole("button", { name: "2 of 3 signed" })).toBeTruthy();
    expect(container.querySelectorAll(".trust-provider")).toHaveLength(3);
    expect(
      Array.from(container.querySelectorAll(".trust-provider")).map((item) => item.textContent),
    ).not.toContainEqual(expect.stringContaining("World ID"));
  });
});

describe("Trust picker, no proof", () => {
  it("shows the choice, rules and the providers unmarked, each with its mark", () => {
    const { container } = render(<Picker hook={state()} />);
    const dialog = screen.getByRole("dialog", { name: /^Trust/ });
    expect(within(dialog).getByText(shortAddress(HOLDER))).toBeTruthy();
    // Nothing server-named to offer: no strip (the row's tip says what proving does).
    expect(container.querySelector(".trust-strip")).toBeNull();
    const proof = screen.getByRole("group", { name: "Proof" });
    expect(
      within(proof).getByRole("button", { name: "2 of 3 signed" }).getAttribute("aria-pressed"),
    ).toBe("true");
    // Rules: a radio per jurisdiction, its mark beside the code, named in full.
    const rules = screen.getByRole("radiogroup", { name: "Rules" });
    const us = within(rules).getByRole("radio", { name: "US rules (BSA)" });
    expect(us.getAttribute("aria-checked")).toBe("true");
    expect(us.textContent).toBe("US");
    expect(us.querySelector("img.trust-flag")).not.toBeNull();
    expect(us.getAttribute("data-tip")).toBe("US rules (BSA)");
    expect(within(rules).getByRole("radio", { name: "EU rules (MiCA)" }).textContent).toBe("EU");
    // Who picks and who is coming: the providers' (i), never lines in the
    // panel. World ID is already a screening provider here, so it is not named again.
    expect(container.querySelector(".trust-soon")).toBeNull();
    const about = screen.getByRole("button", { name: "About the screening providers" });
    fireEvent.click(about);
    expect(about.getAttribute("aria-expanded")).toBe("true");
    const note = document.getElementById(about.getAttribute("aria-controls") ?? "");
    expect(note?.textContent).toBe(
      "The issuer picks 2 of these test signers.Soon: Humanity Protocol, Self.",
    );
    expect(about.getAttribute("aria-describedby")).toBe(note?.id);
    fireEvent.keyDown(about, { key: "Escape" });
    expect(about.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.queryByRole("button", { name: "change" })).toBeNull();
    const rows = Array.from(container.querySelectorAll(".trust-provider"));
    expect(rows.map((item) => item.getAttribute("data-mark"))).toEqual(["none", "none", "none"]);
    expect(container.querySelectorAll(".trust-provider .trust-badge img")).toHaveLength(3);
    // All stand-in keys: said once beside the pick, not as a tag on each name.
    expect(screen.queryAllByText("test signer")).toHaveLength(0);
    // One line per provider: the caption is the row's tip and its screen-reader text.
    const first = container.querySelector(".trust-provider__row");
    expect(first?.getAttribute("data-tip")).toBe("KYC, humanity score, clean hands");
    expect(first?.getAttribute("data-tip-touch")).toBe("on");
    expect(first?.querySelector(".sr-only")?.textContent).toBe(
      ": KYC, humanity score, clean hands",
    );
    expect(container.querySelector(".trust-provider__caption")).toBeNull();
    expect(screen.getByRole("button", { name: "Prove" })).toBeTruthy();
    expect(container.querySelector(".trust-foot")?.textContent).toBe(
      "Permanent public record; costs gas. ",
    );
  });

  it("names the tier only when the server does", () => {
    const { container } = render(<Picker hook={state()} unlocks={["Verified fee 0.15%"]} />);
    // No quote on screen: the tier as named, and no rate.
    expect(container.querySelector(".trust-strip")?.textContent).toBe(
      "Prove to unlock Verified for 24h",
    );
    expect(screen.getByRole("button", { name: "Prove" })).toBeTruthy();
  });

  it("moves the rules choice with the arrow keys, one tab stop for the group", () => {
    const picked: number[] = [];
    render(
      <TrustPicker
        settings={settings}
        choice={{ proofType: 9, jurisdictionId: 1 }}
        onChoice={(choice) => picked.push(choice.jurisdictionId)}
        state={state()}
        nowMs={NOW_MS}
        holder={HOLDER}
        onBack={() => undefined}
        inline
      />,
    );
    const us = screen.getByRole("radio", { name: "US rules (BSA)" });
    const eu = screen.getByRole("radio", { name: "EU rules (MiCA)" });
    expect(us.getAttribute("tabindex")).toBe("0");
    expect(eu.getAttribute("tabindex")).toBe("-1");
    fireEvent.keyDown(us, { key: "ArrowLeft" });
    fireEvent.keyDown(us, { key: "Home" });
    fireEvent.keyDown(us, { key: "End" });
    expect(picked).toEqual([0, 0, 1]);
    // The name already says the rules; the tip is not read a second time.
    expect(us.getAttribute("data-tip-focus")).toBe("off");
  });

  it("states the rate, not dollars, when a quote is on screen", () => {
    const { container } = render(
      <TrustPicker
        settings={settings}
        choice={{ proofType: 9, jurisdictionId: 1 }}
        onChoice={() => undefined}
        state={state()}
        nowMs={NOW_MS}
        holder={HOLDER}
        unlocks={["Verified fee 0.15%"]}
        trustEconomicsLive
        order={{ feeBps: 22, stable: true }}
        onBack={() => undefined}
        inline
      />,
    );
    // The strip says what the row's tip says; Prove names its action only.
    expect(container.querySelector(".trust-strip")?.textContent).toBe(
      "Prove: 0.15% fee instead of 0.22% for 24h",
    );
    expect(screen.getByRole("button", { name: "Prove" })).toBeTruthy();
    expect(container.querySelector(".trust-foot")?.textContent).toBe(
      "Permanent public record; costs gas. ",
    );
    expect(container.textContent).not.toContain("$");
  });

  it("says provider for a 0x04 record and shows what it reveals behind its (i)", () => {
    render(<Picker hook={state()} choice={{ proofType: 4, jurisdictionId: 1 }} />);
    fireEvent.click(screen.getByRole("button", { name: "About the screening providers" }));
    expect(screen.getByText("The issuer picks 1 of these test signers.")).toBeTruthy();
    const info = screen.getByRole("button", { name: "What the record reveals" });
    expect(screen.queryByText("wallet, provider, type, root, rules, time")).toBeNull();
    fireEvent.click(info);
    expect(info.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("wallet, provider, type, root, rules, time")).toBeTruthy();
  });

  it("keeps focus inside and returns on Escape", () => {
    let back = 0;
    render(<Picker hook={state()} onBack={() => (back += 1)} />);
    const dialog = screen.getByRole("dialog");
    const first = screen.getByRole("button", { name: "Back" });
    // The footnote's (i), under Prove: the last stop.
    const last = screen.getByRole("button", { name: "What the record reveals" });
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
  it("opens on a signer, in view and focused, after a click on its mark", () => {
    render(
      <TrustPicker
        settings={settings}
        choice={{ proofType: 9, jurisdictionId: 1 }}
        onChoice={() => undefined}
        state={state({ status: valid(18 * 3600), record })}
        nowMs={NOW_MS}
        holder={HOLDER}
        onBack={() => undefined}
        initialFocus={{ signer: "2" }}
        inline
      />,
    );
    const focused = document.activeElement;
    expect(focused?.classList.contains("trust-provider__row")).toBe(true);
    expect(focused?.closest("[data-provider]")?.getAttribute("data-provider")).toBe("2");
    expect(focused?.textContent).toContain("ZKPassport");
  });

  it("shows the receipt and who recorded it, with an outlined Renew", () => {
    const { container } = render(
      <Picker hook={state({ status: valid(18 * 3600 + 22 * 60), record })} />,
    );
    expect(container.querySelector(".trust-strip__state")?.textContent).toBe("US rules · 18h left");
    // Four rows show; the tier, rules, chain, public and private sit behind
    // the record's (i), with what Renew does.
    const terms = () =>
      Array.from(container.querySelectorAll(".trust-receipt dt")).map((term) => term.textContent);
    expect(terms()).toEqual(["Unlocks", "Proven", "By", "Record"]);
    expect(
      screen.getByText("2 signed, 2 required: Human Passport, ZKPassport (test signers)"),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "What the record reveals" }));
    const note = document.querySelector(".cd-info-note");
    expect(Array.from(note?.querySelectorAll("dt") ?? []).map((term) => term.textContent)).toEqual([
      "Policy",
      "Rules",
      "Network",
      "Public",
      "Private",
    ]);
    expect(screen.getByText("2 providers", { selector: "dd" })).toBeTruthy();
    expect(screen.getByText("US rules (BSA)", { selector: "dd" })).toBeTruthy();
    expect(note?.textContent).toContain("Renew adds a new record; the old one stays.");
    // Held: no "more providers" line; each signer on one line with a time.
    expect(container.querySelector(".trust-soon")).toBeNull();
    expect(screen.getAllByText("6h ago")).toHaveLength(2);
    expect(screen.getByText("not used")).toBeTruthy();
    // "By" says test signer once, and no M of N (Proven says it).
    expect(screen.getByText("wallet, providers, signer count, rules, time")).toBeTruthy();
    const renew = screen.getByRole("button", { name: "Renew" });
    expect(renew.className).toBe("trust-button");
    // What Renew does is the record's (i), not a line under it.
    expect(container.querySelector(".trust-foot")).toBeNull();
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

describe("Trust picker, World ID connectable (staging)", () => {
  const worldSettings = parseCredentialProofSettings(
    {
      live: true,
      chainId: 84532,
      rpcUrl: "https://sepolia.base.org",
      issuerUrl: "https://issuer.example.test/",
      deployment: DEPLOYMENT,
      proofTypes: [4, 9],
      jurisdictionIds: [0, 1],
      worldId: {
        appId: "app_3125140908951847c7425cb7635f092e",
        rpId: "rp_a561e2d5635bc8a5",
        action: "xochi-personhood-84532",
        environment: "staging",
        issuerUrl: "https://issuer-world.example.test/",
      },
      providerNames: {
        "84532": {
          "1": { catalog: "human-passport", testSigner: true },
          "2": { catalog: "zkpassport", testSigner: true },
          "3": "Test signer C",
          "4": { catalog: "world-id" },
        },
      },
    },
    { staging: true },
  );
  const idle: WorldIdConnectState = {
    phase: { kind: "idle" },
    nowMs: NOW_MS,
    start: () => undefined,
    proceed: () => undefined,
    cancel: () => undefined,
    proveAgain: () => undefined,
  };

  const WorldPicker = ({
    hook,
    choice = { proofType: 9, jurisdictionId: 1 },
    world = idle,
  }: {
    hook: CredentialProofState;
    choice?: ProofChoice;
    world?: WorldIdConnectState | null;
  }) => (
    <TrustPicker
      settings={worldSettings}
      choice={choice}
      onChoice={() => undefined}
      state={hook}
      nowMs={NOW_MS}
      holder={HOLDER}
      onBack={() => undefined}
      world={world}
      inline
    />
  );

  it("offers World ID as a connect row, not a provider the issuer picks", () => {
    const { container } = render(<WorldPicker hook={state()} />);
    const screening = Array.from(
      container.querySelectorAll(".trust-provider-list .trust-provider__name"),
    ).map((element) => element.textContent);
    expect(screening).toEqual(["Human Passport", "ZKPassport", "Test signer C"]);
    // 0x09's N counts the providers the issuer asks, never World ID's.
    expect(screen.getByRole("button", { name: "2 of 3 signed" })).toBeTruthy();
    // One line: World ID, its (i), Connect.
    expect(screen.getByRole("button", { name: "Connect World ID" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "About World ID" }));
    expect(
      screen.getByText(
        "Human verified by World ID; credential signed by Xochi's issuer (staging, simulator)",
      ),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "About the screening providers" }));
    expect(screen.getByText("Soon: Humanity Protocol, Self.")).toBeTruthy();
  });

  it("lists World ID as coming when the host passes no IDKit launcher", () => {
    render(<WorldPicker hook={state()} world={null} />);
    expect(screen.queryByRole("button", { name: "Connect World ID" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "About the screening providers" }));
    expect(screen.getByText("Soon: World ID, Humanity Protocol, Self.")).toBeTruthy();
  });

  it("hides World ID before RP-context fetch for a refused third-party host wallet", () => {
    const connectable = worldIdForConnector(worldSettings.worldId, {
      id: HOST_WALLET_ID,
      firstPartyHost: () => false,
    });
    expect(connectable).toBeNull();
    render(<WorldPicker hook={state()} world={null} />);
    expect(screen.queryByRole("button", { name: "Connect World ID" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "About the screening providers" }));
    expect(screen.getByText(/^Soon: World ID/)).toBeTruthy();
  });

  it("gives a World ID session the picker's body: no Prove while it runs", () => {
    render(
      <WorldPicker
        hook={state()}
        choice={{ proofType: 4, jurisdictionId: 1 }}
        world={{ ...idle, phase: { kind: "verifying", step: "app" } }}
      />,
    );
    expect(screen.queryByRole("button", { name: /^Prove/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy();
  });

  it("hides the proof choice and providers while a World ID session runs", () => {
    const { container } = render(
      <WorldPicker
        hook={state()}
        choice={{ proofType: 4, jurisdictionId: 1 }}
        world={{ ...idle, phase: { kind: "connecting", uri: null } }}
      />,
    );
    expect(screen.queryByRole("button", { name: "2 of 3 signed" })).toBeNull();
    expect(container.querySelector(".trust-providers")).toBeNull();
    expect(screen.getByText("Connecting to World ID…")).toBeTruthy();
  });

  it("renews a World ID record from World ID's issuer", () => {
    const sources: (CredentialSource | undefined)[] = [];
    render(
      <WorldPicker
        hook={state({
          status: valid(18 * 3600),
          record: {
            proofType: 4,
            txHash: TX,
            providerId: 4n,
            credentialType: 1,
            credentialRoot: HASH,
          },
          prove: async (source) => {
            sources.push(source);
            return { kind: "skipped" };
          },
        })}
        choice={{ proofType: 4, jurisdictionId: 1 }}
      />,
    );
    expect(screen.getByText("World ID (signed by Xochi issuer)")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Renew" }));
    expect(sources).toHaveLength(1);
    expect(sources[0]?.own).toBe(false);
  });

  it("renews any other record from the deploy's issuer", () => {
    const sources: (CredentialSource | undefined)[] = [];
    render(
      <WorldPicker
        hook={state({
          status: valid(18 * 3600),
          record: {
            proofType: 4,
            txHash: TX,
            providerId: 1n,
            credentialType: 1,
            credentialRoot: HASH,
          },
          prove: async (source) => {
            sources.push(source);
            return { kind: "skipped" };
          },
        })}
        choice={{ proofType: 4, jurisdictionId: 1 }}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Renew" }));
    expect(sources).toEqual([undefined]);
  });
});
