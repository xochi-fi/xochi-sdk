/**
 * Candidate D's Trust row and its picker (staging only, `look:
 * "candidate-d"`): the From wallet's ERC-8262 proof as a compact button
 * beside the order type, opening a sub-page in the token picker's pattern.
 *
 *     Market                 [stamp] Trust: Prove      (no proof)
 *     Market                 [EU flag + check] Trust:  (H)  testnet
 *
 *     [<]  Trust                       [Base Sepolia testnet v]
 *     Proof [Credential|2 of 3 signed] [EU|US]
 *     Screening providers (i)
 *     (H) Human Passport  (Z) ZKPassport  (P) Humanity Protocol
 *     (W) World ID (i)                              [Connect]
 *     [                 Prove                  ]
 *     Permanent public record; costs gas. (i)
 *
 * Every step fits the trade card at the owner's sizes (390x720 up), so
 * nothing scrolls inside the widget (item 53): help lives behind (i)
 * buttons (`InfoTip`), never in a disclosure that grows the panel; the panel
 * is its content's height; the proof choice and the rules share a row; with
 * a proof, a provider that did not sign is its mark only. The status of a
 * running step takes the footnote's line under Prove; the confirm layout
 * holds from confirm until the send settles; World ID's own steps take the
 * picker's body; the network menu stays in the head (fixed while the wallet
 * is on a proof chain), so nothing jumps between steps.
 *
 * The row reads every proof type and jurisdiction offered on its chain and
 * shows the valid one that lasts longest (`trustRowState.ts`); its reads are
 * apart from the picker's choice, so the picker's rules never change it. The
 * chain is the From wallet's when the deploy offers it, else the default,
 * with a network menu in the picker. The flow is the credential section's
 * (`useCredentialProof`): the same prove, confirm step, refusals and receipt.
 * The issuer picks the signing providers (the request names none).
 *
 * Where the chain sets `worldId` (staging), World ID is a provider the holder
 * connects (`WorldIdConnect.tsx`), with or without a proof (listed "not
 * used" beside a proof it did not sign): its credential comes from World
 * ID's issuer and goes through the same prove and confirm step, its record
 * reads "Human (World ID)", and a World ID record renews from that issuer.
 */

import { useQueries, useQuery } from "@tanstack/react-query";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import type { Address } from "viem";
import { useAccount } from "wagmi";

import { RULES_FLAGS } from "../assets/flags/index.js";
import { credentialProofChain, refusesStealth } from "../wagmi.js";
import {
  CredentialRefusalAlert,
  formatClock,
  formatRetry,
  formatTime,
  NETWORK_LABELS,
  pendingNotice,
  useNow,
} from "./CredentialProofPanel.js";
import { InfoTip } from "../components/InfoTip.js";
import { CredentialSubmitNotice } from "./CredentialSubmitNotice.js";
import { chainChip, isTestnet, unsentNote } from "./disclosure.js";
import { choiceThreshold, multiProviderFloor, type PanelProofType } from "./flow.js";
import { ReceiptAnnouncer } from "./OracleReceipt.js";
import { ProviderBadge } from "./ProviderBadge.js";
import { issuerOrigin } from "./request.js";

export { ProviderBadge };
import { CONNECT_PROVIDERS, catalogDisplay } from "./providerCatalog.js";
import { RECORD_SHARES, receiptView } from "./receiptView.js";
import { rulesOf, type Rules } from "./rules.js";
import { orderFee, proofSaving, type OrderFee, type OrderQuote } from "./savings.js";
import { forChain, type CredentialProofConfig, type WorldIdConfig } from "./settings.js";
import { useSharedTip } from "./SharedTip.js";
import { credentialRefusalNotice, credentialSummary, proofNoun } from "./summary.js";
import {
  EXPIRING_SECONDS,
  pickTrust,
  POLICY_WORDS,
  policyTier,
  providerTip,
  signerIds,
  trustRowView,
  proveText,
  type PolicyTier,
  unlockTier,
  unlocksScope,
  withPhase,
  type StatusReading,
  type TrustPick,
  type TrustRowView,
} from "./trustRowState.js";
import {
  credentialPublicClient,
  fetchRecord,
  fetchStatus,
  recordQueryKey,
  statusQueryKey,
  STATUS_REFETCH_MS,
  useCredentialProof,
  type CredentialProofState,
  type ProofChoice,
} from "./useCredentialProof.js";
import { useOverlayFrameExtent, useOverlayHold, type OverlayHold } from "../lib/frameExtent.js";
import { useRefusalLock } from "./useRefusalLock.js";
import {
  useWorldIdConnect,
  WorldIdRow,
  worldIdRenewalSource,
  type WorldIdConnectState,
} from "./WorldIdConnect.js";
import type { IdkitLauncher } from "./worldIdKit.js";

/** `6h`, `12m`, `<1m`: how long ago a proof was recorded, coarse. */
export function agoText(seconds: number): string {
  if (seconds < 60) return "<1m";
  return seconds < 3600
    ? `${String(Math.floor(seconds / 60))}m`
    : `${String(Math.floor(seconds / 3600))}h`;
}

/** `0x7a3F…9c21`. */
export function shortAddress(address: string): string {
  return `${address.slice(0, 6)}…${address.slice(-4)}`;
}

/** The network menu's own words: short enough for the title's line on a phone. */
const MENU_NETWORK_LABELS: Readonly<Record<number, string>> = {
  84532: "Base Sepolia",
  11155111: "Eth Sepolia",
};

function networkOf(settings: CredentialProofConfig): string {
  return NETWORK_LABELS[settings.deployment.chainId] ?? settings.deployment.network;
}

/**
 * The stamp: a document with a check (valid), a clock (expiring), or dashed
 * (none, checking). The row and the picker's strip draw the same one; the
 * glyph tells the states apart, and only expiring is coloured (yellow).
 */
function Stamp({ state, size = 16 }: { state: TrustRowView["state"]; size?: number }) {
  const dashed = state === "none" || state === "checking";
  return (
    <svg
      className="trust-stamp"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeDasharray={dashed ? "3 3" : undefined}
      aria-hidden="true"
    >
      <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
      <path d="M14 3v5h5" />
      {state === "valid" && <path d="m9 14 2 2 4-4" />}
      {state === "expiring" && (
        <>
          <circle cx="12" cy="14.5" r="3.5" />
          <path d="M12 13v1.8l1.1 1" />
        </>
      )}
    </svg>
  );
}

/**
 * The row: one button (stamp, `Trust:`, the word, the rate or the time left)
 * that opens the picker, then the signers' marks, and the testnet tag when
 * the signers are stand-in keys. Each mark is a button named for its
 * provider (`Human Passport, test signer`): its tip shows on hover, keyboard
 * focus and a tap; a click, Enter or Space opens the picker on that signer.
 * A touch tap only shows the tip (the row's own button opens the picker).
 */
export function TrustRowButton({
  view,
  onOpen,
  onOpenSigner,
  buttonRef,
}: {
  view: TrustRowView;
  onOpen: () => void;
  /** Opens the picker with this signer in view and focused; else `onOpen`. */
  onOpenSigner?: (providerId: string) => void;
  buttonRef?: (element: HTMLButtonElement | null) => void;
}) {
  // Stand-in keys: one tag says the marks are testnet signers, not the companies.
  const testnet = view.badges.some((provider) => provider.testSigner);
  // A held proof under rules with a mark: the mark, checked, says "valid".
  const sealed =
    (view.state === "valid" || view.state === "expiring") &&
    view.rules !== null &&
    view.rules.flag !== null
      ? RULES_FLAGS[view.rules.flag]
      : null;
  // A touch tap shows the mark's tip; it does not also open the picker.
  const touched = useRef(false);
  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className="trust-row"
        data-state={view.state}
        aria-label={view.label}
        aria-haspopup="dialog"
        data-tip={view.tip}
        data-tip-focus="off"
        onClick={onOpen}
      >
        {sealed !== null ? (
          // A held proof: a check over the rules' mark (the EU flag for EU rules).
          <span className="trust-row__seal" data-state={view.state}>
            <img className="trust-row__flag" src={sealed} alt="" draggable={false} />
            <svg
              className="trust-row__check"
              width="12"
              height="12"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="3"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="m5 12 5 5 9-10" />
            </svg>
          </span>
        ) : (
          <Stamp state={view.state} />
        )}
        <span className="trust-row__key">Trust:</span>
        <span className="trust-row__word">{view.word}</span>
        {view.rate !== null && <span className="trust-row__rate">{view.rate}</span>}
        {view.left !== null && <span className="trust-row__left">{view.left}</span>}
      </button>
      {view.badges.length > 0 && (
        <span className="trust-row__marks" role="group" aria-label="Signed by">
          {view.badges.map((provider) => (
            <button
              key={provider.id}
              type="button"
              className="trust-mark"
              aria-haspopup="dialog"
              onPointerDown={(event) => {
                touched.current = event.pointerType === "touch";
              }}
              onClick={() => {
                if (touched.current) {
                  touched.current = false;
                  return;
                }
                if (onOpenSigner === undefined) onOpen();
                else onOpenSigner(provider.id);
              }}
            >
              {/* The tip, shown for the button's focus without being read
                  again: the name below already says it. */}
              <span
                className="trust-mark__tip"
                data-tip={providerTip(provider)}
                data-tip-touch="on"
                data-tip-host-focus="on"
              >
                <ProviderBadge provider={provider} />
              </span>
              <span className="sr-only">{providerTip(provider).replace(" · ", ", ")}</span>
            </button>
          ))}
        </span>
      )}
      {testnet && <span className="trust-row__testnet">testnet</span>}
    </>
  );
}

/** Every offered proof type and jurisdiction, read for the holder; shares the picker's cache. */
function useTrustReadings(settings: CredentialProofConfig, address: Address | undefined) {
  const publicClient = useMemo(() => credentialPublicClient(settings), [settings]);
  const { deployment } = settings;
  const combos = useMemo(
    () =>
      settings.proofTypes.flatMap((proofType) =>
        settings.jurisdictionIds.map((jurisdictionId) => ({ proofType, jurisdictionId })),
      ),
    [settings],
  );
  const results = useQueries({
    queries: combos.map(({ proofType, jurisdictionId }) => ({
      queryKey: statusQueryKey(deployment, jurisdictionId, proofType, address),
      enabled: address !== undefined,
      refetchInterval: STATUS_REFETCH_MS,
      queryFn: async () => {
        if (address === undefined) throw new Error("no wallet");
        return fetchStatus({
          publicClient,
          deployment,
          holder: address,
          jurisdictionId,
          proofType,
        });
      },
    })),
  });
  const readings: StatusReading[] = combos.map((combo, index) => {
    const result = results[index];
    return {
      ...combo,
      status: result?.data?.status,
      checkedAt: result?.data?.now ?? null,
      checkedAtMs: result?.data === undefined ? null : result.dataUpdatedAt,
      failed: result?.isError === true,
    };
  });
  return { readings, publicClient };
}

export interface TrustRowProps {
  settings: CredentialProofConfig;
  /** What the server says a valid proof unlocks (`unlocks.ts`), or null. */
  unlocks?: readonly string[] | null;
  trustEconomicsLive?: boolean;
  /** The order on screen, from the Swap panel's quote (`savings.ts`); null without one. */
  quote?: OrderQuote | null;
  /**
   * IDKit for World ID (`@xochi/widget/world-id`'s `launchIdkit`, passed by
   * the host as `worldIdLauncher`). Without it World ID is not connectable.
   */
  launchIdkit?: IdkitLauncher;
  /** Incremented by the first-run guide to open this row's picker. */
  openRequest?: number;
  /** Reports whether the row's currently-read chain has a valid proof. */
  onProvenChange?: (proven: boolean) => void;
}

/**
 * The row for the connected From wallet: on its chain when the deploy offers
 * it, else on the default (or the one picked in the picker).
 */
export function TrustRow({
  settings: all,
  unlocks = null,
  trustEconomicsLive = false,
  quote = null,
  launchIdkit,
  openRequest = 0,
  onProvenChange,
}: TrustRowProps) {
  const { chainId: walletChain } = useAccount();
  const follows = all.chains.some((chain) => chain.chainId === walletChain);
  const [picked, setPicked] = useState<number>(all.chainId);
  // Kept here, across the chain's remount: a pick in the network menu keeps
  // the picker open, with focus back on the menu.
  const [open, setOpen] = useState(false);
  const [focus, setFocus] = useState<PickerFocus>("back");
  const handledOpenRequest = useRef(openRequest);
  useEffect(() => {
    if (openRequest === handledOpenRequest.current) return;
    handledOpenRequest.current = openRequest;
    setFocus("back");
    setOpen(true);
  }, [openRequest]);
  // The picker's held heights, here too: a remount keeps them (the frame and
  // the action stay put on a network switch).
  const hold = useOverlayHold();
  const chainId = follows && walletChain !== undefined ? walletChain : picked;
  const settings = useMemo(() => forChain(all, chainId), [all, chainId]);
  return (
    <TrustRowChain
      key={settings.chainId}
      settings={settings}
      // The menu stays in the picker's head while the wallet is on a proof
      // chain (it follows the wallet then, shown but fixed), so nothing jumps
      // when Prove switches the wallet's network.
      onChain={
        all.chains.length < 2
          ? undefined
          : (next) => {
              setFocus("network");
              setPicked(next);
            }
      }
      chainFixed={follows}
      open={open}
      onOpen={(next, at = "back") => {
        setFocus(at);
        setOpen(next);
      }}
      focus={focus}
      hold={hold}
      unlocks={unlocks}
      trustEconomicsLive={trustEconomicsLive}
      quote={quote}
      launchIdkit={launchIdkit}
      onProvenChange={onProvenChange}
    />
  );
}

/**
 * Where focus lands when the picker mounts: Back, the network menu after a
 * pick, or a signer's row after a click on its mark.
 */
type PickerFocus = "back" | "network" | { signer: string };

/** The tier Prove makes by default: the first proof offered, at the choice's fixed M. */
function offerPolicy(settings: CredentialProofConfig): PolicyTier {
  return policyTier(settings.proofTypes[0] ?? 4, choiceThreshold(settings.jurisdictionIds));
}

/** A third-party host wallet may not start a proof or disclose an RP context request. */
export function worldIdForConnector(
  world: WorldIdConfig | null,
  connector: { readonly id: string; readonly firstPartyHost?: () => boolean } | undefined,
): WorldIdConfig | null {
  return refusesStealth(connector) ? null : world;
}

function TrustRowChain({
  settings,
  onChain,
  chainFixed,
  open,
  onOpen: setOpen,
  focus,
  hold,
  unlocks,
  trustEconomicsLive,
  quote,
  launchIdkit,
  onProvenChange,
}: {
  settings: CredentialProofConfig;
  onChain: ((chainId: number) => void) | undefined;
  /** The wallet is on a proof chain: the menu shows it, fixed. */
  chainFixed: boolean;
  open: boolean;
  onOpen: (open: boolean, focus?: PickerFocus) => void;
  focus: PickerFocus;
  hold: OverlayHold;
  unlocks: readonly string[] | null;
  trustEconomicsLive: boolean;
  quote: OrderQuote | null;
  launchIdkit: IdkitLauncher | undefined;
  onProvenChange: ((proven: boolean) => void) | undefined;
}) {
  const { address, connector } = useAccount();
  const { readings, publicClient } = useTrustReadings(settings, address);
  const [fast, setFast] = useState(false);
  const [counting, setCounting] = useState(false);
  const nowMs = useNow(true, fast || counting ? 1000 : 30_000);
  const pick = pickTrust(readings, nowMs, STATUS_REFETCH_MS);
  const expiring = pick.kind === "proof" && pick.left < EXPIRING_SECONDS;
  useEffect(() => setFast(expiring), [expiring]);
  useEffect(() => onProvenChange?.(pick.kind === "proof"), [onProvenChange, pick.kind]);

  // The signers of the proof shown, from its recording transaction.
  const best = pick.kind === "proof" ? pick.reading : null;
  const recorded = best?.status?.state === "valid" ? best.status : null;
  const base =
    best === null
      ? null
      : {
          chainId: settings.deployment.chainId,
          oracle: settings.deployment.contracts.ERC8262Oracle,
          jurisdictionId: best.jurisdictionId,
          proofType: best.proofType,
        };
  const recordQuery = useQuery({
    queryKey: recordQueryKey(
      base ?? {
        chainId: 0,
        oracle: "0x0000000000000000000000000000000000000000",
        jurisdictionId: 0,
      },
      address,
      recorded?.publicInputsHash ?? null,
    ),
    enabled: address !== undefined && recorded !== null && base !== null,
    staleTime: Infinity,
    retry: 1,
    queryFn: async () => {
      if (address === undefined || recorded === null || base === null) return null;
      return fetchRecord({
        publicClient,
        deployment: settings.deployment,
        key: { ...base, holder: address },
        recorded,
      });
    },
  });

  const tier = unlockTier(unlocks, trustEconomicsLive);
  const record = recordQuery.data ?? null;
  // The rate only for an order paid on the chain this row reads.
  const order = orderFee(quote, [settings.chainId]);
  const view = trustRowView({
    pick,
    record,
    providers: settings.signers,
    tier,
    scope: unlocksScope(settings.jurisdictionId, trustEconomicsLive),
    offer: offerPolicy(settings),
    saving: proofSaving(tier.fee, order),
  });

  // The picker's own flow, on the proof the row shows (else the default).
  const [choice, setChoice] = useState<ProofChoice>(() => ({
    proofType: settings.proofTypes[0] ?? 4,
    jurisdictionId: settings.jurisdictionId,
  }));
  const refusalLock = useRefusalLock(address, settings.chainId, issuerOrigin(settings.issuerUrl));
  const state = useCredentialProof(settings, choice, refusalLock);
  const connectableWorld = worldIdForConnector(settings.worldId, connector);
  // Kept here, apart from the picker: closing it mid-flow keeps the World session's state.
  const world = useWorldIdConnect({
    world: launchIdkit === undefined ? null : connectableWorld,
    deployment: settings.deployment,
    holder: address ?? null,
    prove: state.prove,
    onStart: () => setChoice((current) => ({ ...current, proofType: 4 })),
    launch: launchIdkit,
  });
  // Seconds only while proving counts them; the rest of the picker reads in
  // minutes (`useNow` above), so it does not re-render every second.
  const inFlight = state.phase !== "idle" && state.phase !== "confirming";
  useEffect(() => setCounting(inFlight), [inFlight]);
  const shown = withPhase(
    view,
    state.phase,
    state.pending === null ? null : formatClock(state.pending.sendBy),
  );
  const rowButton = useRef<HTMLButtonElement | null>(null);
  // Back to the row once the picker has unmounted: focused while it is still
  // mounted, its modal guard pulls focus back to Back, which then unmounts
  // and leaves focus on <body>.
  const returnFocus = useRef(false);
  useEffect(() => {
    if (open || !returnFocus.current) return;
    returnFocus.current = false;
    rowButton.current?.focus({ preventScroll: true });
  }, [open]);
  const tip = useSharedTip(true, "end");

  return (
    <span ref={tip.rootRef} className="trust-row-wrap" data-marks={view.badges.length}>
      <TrustRowButton
        view={shown}
        onOpen={() => {
          if (best !== null)
            setChoice({ proofType: best.proofType, jurisdictionId: best.jurisdictionId });
          setOpen(true);
        }}
        onOpenSigner={(signer) => {
          if (best !== null)
            setChoice({ proofType: best.proofType, jurisdictionId: best.jurisdictionId });
          setOpen(true, { signer });
        }}
        buttonRef={(element) => {
          rowButton.current = element;
        }}
      />
      {tip.element}
      {open && (
        <TrustPicker
          settings={settings}
          choice={choice}
          onChoice={setChoice}
          onChain={onChain}
          chainFixed={chainFixed}
          state={state}
          nowMs={nowMs}
          holder={address ?? null}
          unlocks={unlocks}
          trustEconomicsLive={trustEconomicsLive}
          order={order}
          world={connectableWorld === null || launchIdkit === undefined ? null : world}
          initialFocus={focus}
          hold={hold}
          onBack={() => {
            returnFocus.current = true;
            setOpen(false);
          }}
        />
      )}
    </span>
  );
}

/**
 * The panel scrolls inside the visible part of the frame with its action
 * pinned at the foot (credential-trust.css): a control focused under that
 * pinned action is scrolled up into view above it.
 */
function revealAboveFoot(panel: HTMLElement | null, target: EventTarget): void {
  if (panel === null || !(target instanceof HTMLElement)) return;
  const foot = panel.querySelector<HTMLElement>(
    ":scope > .trust-cta, :scope > .credential-proof-actions",
  );
  if (foot === null || foot.contains(target)) return;
  const edge = foot.getBoundingClientRect().top;
  const { bottom } = target.getBoundingClientRect();
  if (bottom > edge) panel.scrollTop += bottom - edge + 8;
}

export interface TrustPickerProps {
  settings: CredentialProofConfig;
  choice: ProofChoice;
  onChoice: (choice: ProofChoice) => void;
  /** Another of `settings.chains`; absent, no network menu (the wallet's chain is followed). */
  onChain?: (chainId: number) => void;
  /** The network follows the wallet's (a proof chain): the menu shows it, disabled. */
  chainFixed?: boolean;
  state: CredentialProofState;
  /** Device milliseconds, ticking while the picker is open. */
  nowMs: number;
  holder: string | null;
  unlocks?: readonly string[] | null;
  trustEconomicsLive?: boolean;
  /** The order on screen, from its quote (`savings.ts`); null without one. */
  order?: OrderFee | null;
  onBack: () => void;
  /** Render in place instead of a portal (screenshots, tests). */
  inline?: boolean;
  /** Focus on mount: Back (default), or the network menu after a pick in it. */
  initialFocus?: PickerFocus;
  /** World ID's connect state, where the chain sets `worldId`; null or absent otherwise. */
  world?: WorldIdConnectState | null;
  /** The held heights, kept by an owner that outlives a remount (`OverlayHold`). */
  hold?: OverlayHold;
}

/** What Tab can reach in the picker: the trap wraps at the first and last of these. */
const FOCUSABLE =
  'a[href], button:not([disabled]), select:not([disabled]), input:not([disabled]), textarea:not([disabled]), summary, [contenteditable="true"], [tabindex]:not([tabindex="-1"])';

/** The picker sub-page: no proof (choose and prove) or a proof (receipt and renew). */
export function TrustPicker({
  settings,
  choice,
  onChoice,
  onChain,
  chainFixed = false,
  state,
  nowMs,
  holder,
  unlocks = null,
  trustEconomicsLive = false,
  order = null,
  onBack,
  inline = false,
  initialFocus = "back",
  world = null,
  hold,
}: TrustPickerProps) {
  const titleId = useId();
  const dialog = useRef<HTMLDivElement | null>(null);
  const panel = useRef<HTMLDivElement | null>(null);
  const stripRef = useRef<HTMLDivElement | null>(null);
  // `data-overflow` while content sits under the pinned action (the panel is
  // taller than the screen and not scrolled to its end): only then does the
  // action fade the content above it out, so a line it cuts reads as more
  // below, not as clipped.
  useLayoutEffect(() => {
    const element = panel.current;
    if (element === null) return undefined;
    const check = () =>
      element.toggleAttribute(
        "data-overflow",
        element.scrollHeight - element.scrollTop - element.clientHeight > 0.5,
      );
    check();
    element.addEventListener("scroll", check, { passive: true });
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(check);
    observer?.observe(element);
    for (const child of Array.from(element.children)) observer?.observe(child);
    return () => {
      element.removeEventListener("scroll", check);
      observer?.disconnect();
    };
  });
  // Framed, the overlay is capped at the frame: grow the frame to its content.
  useOverlayFrameExtent(!inline, dialog, panel, hold);
  const back = useRef<HTMLButtonElement | null>(null);
  const networkMenu = useRef<HTMLSelectElement | null>(null);
  const worldWasAvailable = useRef(world !== null);
  const tip = useSharedTip(true);
  useEffect(() => {
    // A signer's row, after a click on its mark: in view and focused.
    const signer =
      typeof initialFocus === "object"
        ? (Array.from(dialog.current?.querySelectorAll<HTMLElement>("[data-provider]") ?? [])
            .find((item) => item.dataset.provider === initialFocus.signer)
            ?.querySelector<HTMLElement>(".trust-provider__row") ?? null)
        : null;
    if (signer !== null) {
      signer.scrollIntoView?.({ block: "nearest" });
      signer.focus();
      return;
    }
    (initialFocus === "network" ? (networkMenu.current ?? back.current) : back.current)?.focus();
    // Mount only: a later prop change must not pull focus.
  }, []);
  // A connector can become ineligible while the picker is open (for example,
  // a framed wallet moving from an allowed first-party host to a refused host).
  // World ID's row then unmounts. Move focus before paint instead of leaving it
  // on <body>, where the modal guard cannot observe removal of the active node.
  useLayoutEffect(() => {
    if (worldWasAvailable.current && world === null) back.current?.focus();
    worldWasAvailable.current = world !== null;
  }, [world]);
  // Modal: focus that leaves the dialog (a Tab from <body> after the focused
  // control disabled itself or unmounted) comes back to Back.
  useEffect(() => {
    if (inline) return undefined;
    const guard = (event: FocusEvent) => {
      const target = event.target;
      if (dialog.current === null || (target instanceof Node && dialog.current.contains(target)))
        return;
      back.current?.focus();
    };
    document.addEventListener("focusin", guard);
    return () => document.removeEventListener("focusin", guard);
  }, [inline]);

  const chain = credentialProofChain(settings.chainId);
  const network = networkOf(settings);
  const testnet = isTestnet(chain);
  const thresholdM = multiProviderFloor(choice.jurisdictionId);
  const busy = state.phase !== "idle";
  const worldId = world === null ? null : settings.worldId;
  // World ID's provider is outside the config (`settings.signers` only): connected, never
  // in the screening list the issuer picks from, never in 0x09's N.
  const worldProvider =
    worldId === null ? null : (settings.signers.find((p) => p.id === worldId.providerId) ?? null);
  const providerCount = settings.providers.length;
  // A World ID session in flight holds the proof choice at the credential.
  // A World ID session in flight (disclosing, connecting, verifying): the picker's
  // own Prove and Renew wait, so they never take the flow from under its approval.
  const worldActive =
    world !== null && ["disclosing", "connecting", "verifying"].includes(world.phase.kind);
  // A World ID record renews from World ID's issuer (no IDKit needed), not the test issuer.
  const renewSource =
    settings.worldId !== null &&
    state.record?.proofType === 4 &&
    String(state.record.providerId) === settings.worldId.providerId
      ? worldIdRenewalSource(settings.worldId, settings.deployment, { own: false })
      : undefined;
  // That issuer's refusals are its own: they never lock the deploy issuer's Prove (or back).
  const refusalView = renewSource === undefined ? state : state.refusalAt(renewSource.issuer);
  const confirming = state.phase === "confirming";
  // The confirm step's layout, from confirm until the send settles: sending
  // keeps it (the proof stays on screen), so the picker never flips back to
  // the Prove layout and again.
  const atConfirm = state.pending !== null;
  // World ID's own steps (its disclosure, the QR, its approval, a failure)
  // take the picker's body in place of the proof choice and Prove, so they
  // fit the panel instead of opening inside it.
  const worldStep =
    !atConfirm &&
    world !== null &&
    world.phase.kind !== "idle" &&
    !(world.phase.kind === "verified" && busy);
  // Prove unmounted under focus as confirm replaced it: move focus to the
  // step's action, without scrolling the frame or the host page.
  useEffect(() => {
    if (!confirming) return;
    panel.current
      ?.querySelector<HTMLButtonElement>(".credential-proof-send")
      ?.focus({ preventScroll: true });
  }, [confirming]);
  // Signing, proving, sending: Prove disables under focus, which would drop
  // it to <body>. The status line under it says what is happening (the live
  // status): focus goes there, so a screen reader keeps its place.
  const inFlight = busy && !confirming;
  useEffect(() => {
    if (!inFlight) return;
    const active = document.activeElement;
    const lost =
      active === null ||
      active === document.body ||
      (active instanceof HTMLButtonElement && active.disabled) ||
      (panel.current !== null && !panel.current.contains(active) && !inline);
    if (!lost) return;
    // Sending keeps the confirm step: its (aria-disabled) Send proof holds focus.
    const target = atConfirm
      ? panel.current?.querySelector<HTMLElement>(".credential-proof-send")
      : stripRef.current;
    target?.focus({ preventScroll: true });
  }, [inFlight, inline, atConfirm]);
  // The step's status line goes when the step ends (a failure, a refusal):
  // focus it held comes to the action, so Escape and Tab still work.
  useEffect(() => {
    if (inFlight) return;
    const active = document.activeElement;
    if (active !== null && active !== document.body) return;
    panel.current
      ?.querySelector<HTMLButtonElement>(".trust-cta button:not([disabled])")
      ?.focus({ preventScroll: true });
  }, [inFlight]);
  const { tier, fee } = unlockTier(unlocks, trustEconomicsLive);

  // This choice's status, read and advanced like the row's.
  const reading: StatusReading = {
    proofType: choice.proofType,
    jurisdictionId: choice.jurisdictionId,
    status: state.status,
    checkedAt: state.checkedAt,
    checkedAtMs: state.checkedAtMs,
    failed: state.statusError !== null,
  };
  const pick: TrustPick = pickTrust([reading], nowMs, STATUS_REFETCH_MS);
  const live =
    state.checkedAt === null || state.checkedAtMs === null
      ? state.checkedAt
      : state.checkedAt + Math.max(0, Math.floor((nowMs - state.checkedAtMs) / 1000));
  const proven = pick.kind === "proof";
  const expiring = proven && pick.left < EXPIRING_SECONDS;
  const saving = proofSaving(fee, order);
  const offer = policyTier(choice.proofType, choice.proofType === 9 ? thresholdM : 1);
  const row = trustRowView({
    pick,
    record: state.record,
    providers: settings.signers,
    tier: { tier, fee },
    scope: unlocksScope(settings.jurisdictionId, trustEconomicsLive),
    offer,
    saving,
  });
  const rules = rulesOf(choice.jurisdictionId);

  const receipt = state.refused
    ? { line: null, card: null, record: null }
    : receiptView({
        proofType: choice.proofType as PanelProofType,
        jurisdictionId: choice.jurisdictionId,
        providerCount,
        thresholdM,
        status: state.status,
        phase: state.phase,
        phaseElapsedMs: Math.max(0, nowMs - state.phaseStartedMs),
        checkedAt: live,
        network,
        testnet,
        oracle: settings.deployment.contracts.ERC8262Oracle,
        explorerUrl: chain?.blockExplorers?.default.url.replace(/\/+$/, "") ?? null,
        record: state.record,
        recordError: state.recordError,
        providerNames: settings.providerNames,
        worldProviderId: settings.worldId?.providerId ?? null,
        testSigner: signerIds(state.record).some((id) =>
          settings.signers.some((provider) => provider.id === id && provider.testSigner),
        ),
        unlocks,
        trustEconomicsLive,
        formatTime,
      });
  const { summary } = credentialSummary({
    proof: proofNoun(choice.proofType, thresholdM, providerCount),
    refused: state.refused,
    status: state.status,
    statusError: state.statusError,
    checkedAt: live,
    network,
    formatTime,
  });
  const notice =
    refusalView.refusal === null
      ? null
      : credentialRefusalNotice({
          refusal: refusalView.refusal,
          retryAtMs: refusalView.retryAtMs,
          nowMs: state.nowMs,
          network,
          formatTime: (seconds) => formatRetry(seconds, state.nowMs),
        });
  const hard = notice?.tone === "hard";
  const waitLabel = refusalView.waiting && notice?.retry ? notice.retry : null;
  const signed = new Set(signerIds(state.record));
  // With a proof: the config providers, and an outside-config signer (World ID's) that signed it.
  const recordList = settings.signers.filter(
    (provider) => settings.providers.includes(provider) || signed.has(provider.id),
  );
  const fraction = receipt.card?.expires.fraction ?? 0;
  const ago =
    state.status?.state === "valid" && live !== null
      ? `${agoText(live - state.status.recordedAt)} ago`
      : null;
  const shares = RECORD_SHARES[choice.proofType === 9 ? 9 : 4];
  const pickCount = choice.proofType === 9 ? thresholdM : 1;

  const strip =
    pick.kind === "proof" ? (
      <div
        ref={stripRef}
        className="trust-strip"
        data-state={expiring ? "expiring" : "valid"}
        tabIndex={-1}
      >
        <div className="trust-strip__line">
          <span className="trust-strip__state">
            <Stamp state={expiring ? "expiring" : "valid"} size={14} />
            <span>{row.tip}</span>
          </span>
        </div>
        <span
          className="trust-strip__bar"
          role="meter"
          aria-label="Time left"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(fraction * 100)}
        >
          <span style={{ width: `${String(fraction * 100)}%` }} />
        </span>
      </div>
    ) : pick.kind === "checking" ? (
      <div ref={stripRef} className="trust-strip" data-state="checking" tabIndex={-1}>
        <div className="trust-strip__line">
          <span className="trust-strip__state">
            <Stamp state="checking" size={14} />
            {pick.failed ? "Could not read your proof" : "Reading your proof"}
          </span>
          {pick.failed && (
            <button
              type="button"
              className="trust-link"
              disabled={state.refreshing}
              onClick={state.refresh}
            >
              {state.refreshing ? "checking" : "check again"}
            </button>
          )}
        </div>
      </div>
    ) : row.tip !== proveText({ tier: null, saving: null, offer }) ? (
      // No proof, and the server names what proving brings (a tier or a
      // lower fee): one line, kept through the flow so nothing moves.
      <div className="trust-strip" data-state="none">
        <div className="trust-strip__line">
          <span className="trust-strip__state">
            <Stamp state="none" size={14} />
            {row.tip}
          </span>
        </div>
      </div>
    ) : null;
  // No proof and nothing server-named to offer: the Trust row's own words
  // ("a provider checks your wallet") need no strip. While signing, proving
  // or sending, the step's status takes the footnote's line under the action
  // (the same height: nothing moves).
  const busyLine =
    busy && receipt.line !== null
      ? `${receipt.line.mark} ${receipt.line.claim}${receipt.line.tail !== null ? ` (${receipt.line.tail})` : ""}`
      : null;

  const listed = proven ? recordList : settings.providers;
  // Every one a stand-in key: said once beside the pick, not on each name
  // (a held proof's By row says it for its signers).
  const allTestSigners = listed.length > 0 && listed.every((p) => p.testSigner);
  // At confirm: who the issuer picked for the proof being sent (the summary).
  const picked =
    state.pending === null
      ? null
      : new Set(
          (state.pending.proofType === 4
            ? [state.pending.credential.providerId]
            : state.pending.signals.signers
          ).map((id) => String(id)),
        );
  const pickedNames = listed.filter((p) => picked?.has(p.id)).map((p) => p.name);
  // At confirm, what is being sent: the choice made, in the receipt's rows.
  const choiceSummary = (
    <dl className="trust-receipt trust-confirm-choice">
      <Row term="Proof">
        {choice.proofType === 4
          ? "Credential"
          : `${String(thresholdM)} of ${String(providerCount)} signed`}
      </Row>
      <Row term="Rules">
        <RulesMark rules={rules} />
      </Row>
      <Row term="Network">{testnet ? `${network} testnet` : network}</Row>
      {pickedNames.length > 0 && (
        <Row term="Picked" wrap>
          {`${pickedNames.join(", ")}${allTestSigners ? " (test signer)" : ""}`}
        </Row>
      )}
    </dl>
  );
  // Providers a user could still connect, said in the providers' (i).
  const soon = CONNECT_PROVIDERS.filter(
    ({ key }) =>
      !(key === "world-id" && world !== null) &&
      !settings.providers.some((provider) => provider.catalog === key),
  ).map(({ key }) => catalogDisplay(key).name);
  // With a proof, World ID (outside the config, never in the issuer's pick)
  // is listed too: signed, or not used with its Connect under the list.
  const worldListed =
    proven && worldProvider !== null && !listed.includes(worldProvider) ? [worldProvider] : [];
  const providers = (
    <section className="trust-providers" aria-labelledby={`${titleId}-providers`}>
      <div className="trust-label-line">
        <h3 id={`${titleId}-providers`} className="trust-label">
          Screening providers
        </h3>
        <InfoTip label="About the screening providers">
          {!proven && (
            <p>{`The issuer picks ${String(pickCount)} of these${allTestSigners ? " test signers" : ""}.`}</p>
          )}
          {proven && <p>Each provider that signed your proof is marked.</p>}
          {soon.length > 0 && <p>{`Soon: ${soon.join(", ")}.`}</p>}
        </InfoTip>
      </div>
      {/* One line: with a proof, a provider that did not sign is its mark
          only (its name and "not used" are its tip and accessible name). */}
      <ul className="trust-provider-list" data-proven={proven ? "" : undefined}>
        {[...listed, ...worldListed].map((provider) => {
          // Marked only once a record is read: signed, or not used.
          const mark =
            proven && state.record !== null
              ? signed.has(provider.id)
                ? "signed"
                : "unused"
              : null;
          const tip =
            mark === "unused"
              ? `${provider.name}: not used${provider.caption === null ? "" : `. ${provider.caption}`}`
              : (provider.caption ?? undefined);
          return (
            <li
              key={provider.id}
              className="trust-provider"
              data-mark={mark ?? "none"}
              data-provider={provider.id}
            >
              {/* The caption is the row's tip (pointer, or a tap) and read
                  with the row by a screen reader. */}
              <div
                className="trust-provider__row"
                tabIndex={-1}
                data-tip={tip}
                data-tip-touch={tip === undefined ? undefined : "on"}
              >
                <ProviderBadge provider={provider} size="list" />
                <span className={mark === "unused" ? "sr-only" : "trust-provider__text"}>
                  <span className="trust-provider__nameline">
                    <span className="trust-provider__name">{provider.name}</span>
                    {provider.testSigner && !allTestSigners && (
                      <span className="trust-provider__tag">test signer</span>
                    )}
                    {provider.caption !== null && (
                      <span className="sr-only">{`: ${provider.caption}`}</span>
                    )}
                  </span>
                </span>
                {mark !== null && (
                  <span className="trust-provider__status">
                    {mark === "signed" && <Check />}
                    {mark === "signed" ? (
                      <>
                        <span className="sr-only">recorded </span>
                        {ago ?? "recorded"}
                      </>
                    ) : (
                      <span className="sr-only">not used</span>
                    )}
                  </span>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );

  const card = receipt.card;
  const grid =
    proven && card !== null ? (
      <dl className="trust-receipt">
        {/* Wraps: its "(staging)" qualifier is never cut. */}
        <Row term="Unlocks" wrap>
          {card.unlocks}
        </Row>
        <Row term="Proven" wrap>
          {card.proven}
        </Row>
        <Row term="By" wrap>
          {row.by ?? card.by.provider}
        </Row>
        <Row term="Record" wrap>
          <LinkText link={card.on.oracle} label={`Oracle ${card.on.oracle.text} on the explorer`} />
          {" · "}
          {card.on.tx === "missing" ? (
            "tx not found"
          ) : card.on.tx === "read-failed" ? (
            <>
              tx unread{" "}
              <button type="button" className="trust-link" onClick={state.retryRecord}>
                retry
              </button>
            </>
          ) : (
            <>
              tx{" "}
              <LinkText
                link={card.on.tx}
                label={`Transaction ${card.on.tx.text} on the explorer`}
              />
            </>
          )}
        </Row>
      </dl>
    ) : null;
  // The rest of the receipt, behind the record's (i): the tier, the rules,
  // the chain and what the record makes public and keeps private.
  const reveal =
    proven && card !== null ? (
      <InfoTip label="What the record reveals">
        <dl>
          <dt>Policy</dt>
          <dd>{row.policy === null ? "reading" : POLICY_WORDS[row.policy]}</dd>
          <dt>Rules</dt>
          <dd>{rules.name}</dd>
          <dt>Network</dt>
          <dd>{network}</dd>
          <dt>Public</dt>
          <dd>{card.shared.public}</dd>
          <dt>Private</dt>
          <dd>{card.shared.private}</dd>
        </dl>
        <p>Renew adds a new record; the old one stays.</p>
      </InfoTip>
    ) : null;
  // No proof: what proving records, behind the footnote's (i).
  const recordTip = (
    <InfoTip label="What the record reveals">
      <p>
        Your wallet signs; the issuer's test signers vouch. Then one paid send records it. No app
        needed.
      </p>
      <dl>
        <dt>Public</dt>
        <dd>{shares.public}</dd>
        <dt>Private</dt>
        <dd>{shares.private}</dd>
      </dl>
    </InfoTip>
  );

  // The error goes with the action it is about, inside its pinned block, so
  // a short screen never scrolls it under the action (Prove, Renew, Send proof).
  // A refusal or an error takes the footnote's place above the action.
  const failed = notice !== null || Boolean(state.error);
  const errorBlock = (
    <>
      {notice !== null && <CredentialRefusalAlert notice={notice} />}
      {state.error ? (
        <div className="credential-proof-error" role="alert">
          {state.error}
        </div>
      ) : null}
    </>
  );
  const action = worldStep ? null : state.pending !== null ? (
    <CredentialSubmitNotice
      notice={pendingNotice(state.pending, {
        network,
        testnet,
        jurisdictionId: choice.jurisdictionId,
        providerCount,
        providerNames: settings.providerNames,
        renewal: proven,
        worldProviderId: settings.worldId?.providerId ?? null,
      })}
      onConfirm={() => state.answerSubmit(true)}
      onDecline={() => state.answerSubmit(false)}
      // What it reveals is the headline's (i), so the step stays one screen.
      compact
      sending={state.phase === "submitting"}
      error={state.error}
      split
    />
  ) : hard || pick.kind === "checking" ? null : proven ? (
    <div className="trust-cta">
      {errorBlock}
      <button
        type="button"
        className={expiring ? "trust-button trust-button--primary" : "trust-button"}
        disabled={busy || worldActive || refusalView.waiting}
        onClick={() => void state.prove(renewSource)}
      >
        {waitLabel !== null ? `Renew ${waitLabel}` : "Renew"}
      </button>
    </div>
  ) : (
    <div className="trust-cta">
      {errorBlock}
      <button
        type="button"
        className="trust-button trust-button--primary"
        disabled={busy || worldActive || state.waiting || state.refused}
        onClick={() => void state.prove()}
      >
        {waitLabel !== null ? `Prove ${waitLabel}` : "Prove"}
      </button>
      {/* What proving records, or the step's status while it runs: one line. */}
      {busyLine !== null ? (
        <div ref={stripRef} className="trust-foot trust-foot--status" tabIndex={-1}>
          {busyLine}
        </div>
      ) : (
        !failed && <p className="trust-foot">First proof: sign, then send it (gas). {recordTip}</p>
      )}
    </div>
  );

  // Modal: Tab and Shift+Tab stay inside; Escape and Back return to the row.
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      event.stopPropagation();
      onBack();
      return;
    }
    if (event.key !== "Tab" || dialog.current === null) return;
    const items = Array.from(dialog.current.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
      (element) => element.getAttribute("aria-hidden") !== "true",
    );
    const first = items[0];
    const last = items[items.length - 1];
    if (first === undefined || last === undefined) return;
    const active = document.activeElement;
    if (event.shiftKey && (active === first || !dialog.current.contains(active))) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && (active === last || !dialog.current.contains(active))) {
      event.preventDefault();
      first.focus();
    }
  };

  const body = (
    <div
      ref={dialog}
      className={inline ? "trust-picker trust-picker--inline" : "trust-picker"}
      role="dialog"
      aria-modal={inline ? undefined : true}
      aria-labelledby={titleId}
      onKeyDown={onKeyDown}
    >
      <div
        ref={(element) => {
          panel.current = element;
          // The tip is placed in the panel (its containing block), so it is
          // measured from the panel, not the wider overlay.
          tip.rootRef(element);
        }}
        className="credential-proof trust-picker__panel"
        data-style="candidate-d"
        onFocus={(event) => revealAboveFoot(panel.current, event.target)}
      >
        <ReceiptAnnouncer text={receipt.line?.announce ?? summary} />
        <div className="trust-head">
          <button
            ref={back}
            type="button"
            className="trust-back"
            aria-label="Back"
            onClick={onBack}
          >
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="m15 18-6-6 6-6" />
            </svg>
          </button>
          <h2 id={titleId} className="trust-title">
            Trust
            {holder !== null && <span className="sr-only">{` for ${shortAddress(holder)}`}</span>}
          </h2>
          {/* The network, in the title's line: a menu where the deploy offers more than one. */}
          {onChain !== undefined && settings.chains.length > 1 ? (
            <select
              ref={networkMenu}
              className="trust-rules trust-network"
              aria-label={chainFixed ? "Network (your wallet's)" : "Network"}
              value={settings.chainId}
              disabled={busy || chainFixed}
              onChange={(event) => onChain(Number(event.target.value))}
            >
              {settings.chains.map(({ chainId, deployment }) => (
                <option key={chainId} value={chainId}>
                  {/* Short, so the menu never cuts it ("Sepolia" already says testnet). */}
                  {MENU_NETWORK_LABELS[chainId] ??
                    chainChip({ network: NETWORK_LABELS[chainId] ?? deployment.network, testnet })
                      .wide}
                </option>
              ))}
            </select>
          ) : (
            holder !== null && (
              <span className="trust-holder" aria-hidden="true">
                {shortAddress(holder)}
              </span>
            )
          )}
        </div>
        {strip}
        {grid !== null && (
          <div className="trust-receipt-wrap">
            {grid}
            {/* At a renewal's confirm, the confirm's own (i) says what is public. */}
            {reveal !== null && !atConfirm && reveal}
          </div>
        )}
        {!proven && !atConfirm && !worldStep && pick.kind !== "checking" && (
          <section className="trust-prove" aria-labelledby={`${titleId}-prove`}>
            <h3 id={`${titleId}-prove`} className="trust-label">
              Proof
            </h3>
            <div className="trust-prove__row">
              {settings.proofTypes.length > 1 && (
                <div className="trust-segments" role="group" aria-label="Proof">
                  {settings.proofTypes.map((type) => (
                    <button
                      key={type}
                      type="button"
                      className="trust-segment"
                      aria-pressed={choice.proofType === type}
                      disabled={busy || worldActive}
                      onClick={() => onChoice({ ...choice, proofType: type })}
                    >
                      {type === 4
                        ? "Credential"
                        : `${String(choiceThreshold(settings.jurisdictionIds))} of ${String(providerCount)} signed`}
                    </button>
                  ))}
                </div>
              )}
              {settings.jurisdictionIds.length > 1 && (
                <RulesChoice
                  ids={settings.jurisdictionIds}
                  value={choice.jurisdictionId}
                  disabled={busy}
                  onChange={(jurisdictionId) => onChoice({ ...choice, jurisdictionId })}
                />
              )}
            </div>
          </section>
        )}
        {/* At confirm, what is being sent; a renewal's receipt card already says it. */}
        {atConfirm ? (proven ? null : choiceSummary) : worldStep ? null : providers}
        {/* World ID, outside the issuer's pick: one line with Connect, with or
            without a proof (a World ID proof adds its own record). */}
        {!atConfirm &&
          pick.kind !== "checking" &&
          world !== null &&
          worldId !== null &&
          worldProvider !== null &&
          !signed.has(worldProvider.id) && (
            <WorldIdRow
              connect={world}
              world={worldId}
              provider={worldProvider}
              badge={<ProviderBadge provider={worldProvider} size="list" />}
              busy={busy}
              network={network}
            />
          )}
        {/* Without an action (a hard refusal, a status read), it stands alone. */}
        {action === null && errorBlock}
        {state.unsent !== null && state.lastCredential !== null && choice.proofType === 4 && (
          <p className="credential-proof-note">
            {unsentNote(state.unsent, state.lastCredential.providerId, settings.providerNames)}
          </p>
        )}
        {action}
        {tip.element}
      </div>
    </div>
  );
  return inline ? body : createPortal(body, document.body);
}

/** A region mark and its code (`[flag] EU`); the full name is the tip and the accessible name. */
export function RulesMark({ rules, full = true }: { rules: Rules; full?: boolean }) {
  return (
    <span className="trust-rules-mark">
      {rules.flag !== null && (
        <img
          className="trust-flag"
          src={RULES_FLAGS[rules.flag]}
          alt=""
          aria-hidden="true"
          draggable={false}
        />
      )}
      <span>{full ? rules.name : rules.code}</span>
    </span>
  );
}

/**
 * The rules choice: one radio per jurisdiction offered, each its mark and
 * code; the tip (hover, a tap, or keyboard focus) and the accessible name are
 * the rules' full name.
 */
function RulesChoice({
  ids,
  value,
  disabled,
  onChange,
}: {
  ids: readonly number[];
  value: number;
  disabled: boolean;
  onChange: (jurisdictionId: number) => void;
}) {
  // Arrows move and wrap; Home and End go to the first and the last.
  const move = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const target =
      event.key === "ArrowRight" || event.key === "ArrowDown"
        ? (index + 1) % ids.length
        : event.key === "ArrowLeft" || event.key === "ArrowUp"
          ? (index - 1 + ids.length) % ids.length
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? ids.length - 1
              : null;
    if (target === null) return;
    event.preventDefault();
    const next = ids[target];
    if (next === undefined) return;
    onChange(next);
    const group = event.currentTarget.parentElement;
    group?.querySelector<HTMLButtonElement>(`[data-rules="${String(next)}"]`)?.focus();
  };
  return (
    <div className="trust-rules-choice" role="radiogroup" aria-label="Rules">
      {ids.map((id, index) => {
        const rules = rulesOf(id);
        const checked = id === value;
        return (
          <button
            key={id}
            type="button"
            role="radio"
            className="trust-rules-option"
            data-rules={id}
            aria-checked={checked}
            aria-label={rules.name}
            tabIndex={checked ? 0 : -1}
            disabled={disabled}
            data-tip={rules.name}
            data-tip-touch="on"
            data-tip-focus="off"
            onClick={() => onChange(id)}
            onKeyDown={(event) => move(event, index)}
          >
            <RulesMark rules={rules} full={false} />
          </button>
        );
      })}
    </div>
  );
}

/** The signed mark beside a provider: the stamp's check, in the same stroke. */
function Check() {
  return (
    <svg
      className="trust-check"
      width="12"
      height="12"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="m5 12 5 5 9-10" />
    </svg>
  );
}

function Row({
  term,
  wrap = false,
  children,
}: {
  term: string;
  /** Wrap rather than cut (the Public row: every public field shows). */
  wrap?: boolean;
  children: ReactNode;
}) {
  return (
    <div className="trust-receipt__row">
      <dt>{term}</dt>
      <dd data-wrap={wrap ? "true" : undefined}>{children}</dd>
    </div>
  );
}

function LinkText({ link, label }: { link: { text: string; href: string | null }; label: string }) {
  return link.href === null ? (
    <span>{link.text}</span>
  ) : (
    <a href={link.href} target="_blank" rel="noopener noreferrer" aria-label={label}>
      {link.text}
    </a>
  );
}
