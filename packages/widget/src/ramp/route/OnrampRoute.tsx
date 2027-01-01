import { useContext, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { useAccountModal, useConnectModal } from "@rainbow-me/rainbowkit";
import { WagmiContext, useAccount, useConfig, useSwitchChain } from "wagmi";
import { formatUnits } from "viem";
import {
  tokenLabel,
  createRampClient,
  createXochiRampLeg,
  isChainId,
  stealthDestinationChains,
  type RampAction,
  type RampMoney,
  type RampOperationStore,
  type RampProvider,
  type RampSnapshot,
} from "@xochi/client";
import { listedTokenInfo } from "../../lib/tokenInfo.js";
import {
  CLAIM_IN_XOCHI_APP,
  useClaimInXochiApp,
  useOpenClaim,
} from "../../components/widgetTabsContext.js";
import { CloseIcon, IconButton } from "../../components/Icons.js";
import { AddressValue } from "../../components/AddressValue.js";
import { InfoPopover } from "../../components/InfoPopover.js";
import { TokenMark } from "../../components/Marks.js";
import { modeIcon } from "../../components/SettlementIcons.js";
import { Elapsed } from "../../components/StepProgress.js";
import { useCapabilities } from "../../hooks/useCapabilities.js";
import { useStealth } from "../../hooks/useStealth.js";
import { useIntent } from "../../hooks/useIntent.js";
import {
  fillOverdueThresholdMs,
  hasPaymentProgress,
  quotedFillWindowMs,
} from "../../lib/fillTiming.js";
import { findTokenBySymbol, STEALTH_SETTLEMENT_LIVE } from "../../pages/trade/config.js";
import { parseStealthMetaAddress } from "../../pages/send/stealthRecipient.js";
import { chainName } from "../../pages/send/addressSend.js";
import { useEmbedDefaults } from "../../pages/trade/useEmbedDefaults.js";
import { policyHolds } from "../../pages/trade/embedParams.js";
import { truncateAddress } from "../../utils/format.js";
import { getRampSummary, saveRampMove } from "../recovery/summaries.js";
import { findOnrampRoute } from "./routeActivity.js";
import {
  moneyAmount,
  RampRouteSteps,
  type MainButton,
  type MoveProgress,
  type MoveTarget,
} from "./RampRouteSteps.js";
import { routeMachineStatus, useXochiRampDriver } from "./useXochiRampDriver.js";

/** Mounted only for confirmed, released Peer USDC; it never sends Peer facts to the solver. */
interface OnrampRouteProps {
  snapshot: RampSnapshot;
  onSnapshot(snapshot: RampSnapshot): void;
  store: RampOperationStore;
  peer: RampProvider;
  received: RampMoney;
  wallet: string;
  /** The payment app this purchase was paid with. */
  rail: { id: string; label: string };
  /** Leave the finished purchase. */
  onDone?: () => void;
}
export function OnrampRoute(props: OnrampRouteProps) {
  const config = useContext(WagmiContext);
  if (!config)
    return (
      <RampRouteSteps
        {...props}
        mode="Public"
        quoteDisabled
        setupNote="Connect the wallet you bought with."
        onAction={() => {}}
      />
    );
  return <ConnectedOnrampRoute {...props} />;
}
function ConnectedOnrampRoute({
  snapshot,
  onSnapshot,
  store,
  peer,
  received,
  wallet,
  rail,
  onDone,
}: OnrampRouteProps) {
  const { address, chainId } = useAccount();
  const { openConnectModal } = useConnectModal();
  const { openAccountModal } = useAccountModal();
  const { switchChain, isPending: switching } = useSwitchChain();
  const openClaim = useOpenClaim();
  const config = useConfig();
  const { capabilities, state: routesState } = useCapabilities();
  const stealth = useStealth();
  const claimInApp = useClaimInXochiApp();
  const embed = useEmbedDefaults();
  const [restored] = useState(() => findOnrampRoute(wallet, snapshot.operation_id, received));
  // What this purchase last tried to move to survives a failed quote and a
  // reload, so a Stealth move is never retried as a Public one.
  const [saved] = useState(() => getRampSummary(snapshot.operation_id)?.move);
  const [targetKey, setTargetKey] = useState(
    saved?.to ?? (restored ? `${restored.data.toChainId}:${restored.data.toToken}` : ""),
  );
  const [settlement, setSettlement] = useState<"public" | "stealth">(
    saved?.settlement ?? (restored?.data.settlementType === "stealth" ? "stealth" : "public"),
  );
  const [recipientKind, setRecipientKind] = useState<"own" | "other">(
    saved?.payee ?? (restored?.data.stealthPayee === "other" ? "other" : "own"),
  );
  const [metaInput, setMetaInput] = useState("");
  const [pending, setPending] = useState<RampAction>();
  const busy = pending !== undefined;
  const [note, setNote] = useState("");
  const lock = useRef(false);
  const sameWallet = address?.toLowerCase() === wallet.toLowerCase();
  const bound = sameWallet && chainId === 8453;
  const trustedStealth = stealthDestinationChains(capabilities);
  const opened = embed.settled ?? embed.seed;
  const served = useMemo(() => {
    if (routesState !== "live") return [];
    const seen = new Set<string>();
    return (capabilities.routes ?? []).flatMap((route) => {
      const { origin, destination } = route;
      if (
        origin.chainId !== 8453 ||
        origin.token !== "USDC" ||
        destination.kind !== "chain" ||
        !isChainId(destination.chainId) ||
        !config.chains.some((c) => c.id === destination.chainId)
      )
        return [];
      const token = findTokenBySymbol(destination.chainId, destination.token);
      if (
        !token ||
        !policyHolds(
          opened,
          {
            fromChainId: 8453,
            fromSymbol: "USDC",
            toChainId: destination.chainId,
            toSymbol: token.symbol,
          },
          formatUnits(BigInt(received.atomic), received.asset.decimals),
        )
      )
        return [];
      const key = `${destination.chainId}:${token.address}`;
      if (seen.has(key)) return [];
      seen.add(key);
      return [{ key, chainId: destination.chainId, token, privacyModes: route.privacyModes }];
    });
  }, [capabilities, routesState, config.chains, opened, received]);
  // Stealth lists only what Stealth can reach: a choice never turns it Public.
  const targets =
    settlement === "public"
      ? served.filter((t) => t.privacyModes.includes("public"))
      : served.filter(
          (t) =>
            STEALTH_SETTLEMENT_LIVE &&
            t.privacyModes.includes("stealth") &&
            trustedStealth.includes(t.chainId),
        );
  const target = targets.find((t) => t.key.toLowerCase() === targetKey.toLowerCase()) ?? targets[0];
  const checked = parseStealthMetaAddress(metaInput);
  const meta =
    recipientKind === "other" ? (checked.ok ? checked.recipient : null) : stealth.metaAddress;
  const recipient =
    settlement === "public"
      ? wallet
      : recipientKind === "other"
        ? checked.ok
          ? checked.recipient.encoded
          : ""
        : (stealth.encodedMetaAddress ?? "");
  const authorized =
    bound &&
    snapshot.peer.state === "completed" &&
    snapshot.peer.payout_state !== "held" &&
    routesState === "live" &&
    !!target &&
    target.privacyModes.includes(settlement) &&
    (settlement === "public" ||
      (STEALTH_SETTLEMENT_LIVE && trustedStealth.includes(target.chainId) && !!meta));
  const source = findTokenBySymbol(8453, "USDC")!;
  const asset = target
    ? {
        kind: "crypto" as const,
        chain_id: `eip155:${target.chainId}`,
        asset_id: target.token.address,
        symbol: target.token.symbol,
        decimals: target.token.decimals,
      }
    : received.asset;
  const intent = useIntent({
    fromChainId: 8453,
    toChainId: target?.chainId ?? 8453,
    fromToken: source.address,
    toToken: target?.token.address ?? source.address,
    settlementPreference: settlement,
    settlementAuthorized: authorized,
    stealthMetaAddress:
      settlement === "stealth" && meta && target
        ? {
            spendingPubKey: meta.spendingPubKey,
            viewingPubKey: meta.viewingPubKey,
            chainId: target.chainId,
          }
        : undefined,
    paused: true,
    manualQuoteRefresh: true,
    ref: embed.codes.ref ?? undefined,
    promo: embed.codes.promo ?? undefined,
  });
  const driver = useXochiRampDriver({
    intent,
    pay: received,
    receiveAsset: asset,
    recipient,
    settlement,
    authorized,
    operationId: snapshot.operation_id,
    wallet,
    payee: recipientKind,
    routeState: snapshot.xochi?.state,
  });
  const funding = useMemo(() => received, [received.atomic, JSON.stringify(received.asset)]);
  const leg = useMemo(
    () => createXochiRampLeg({ store, driver, delivered: funding }),
    [store, driver, funding],
  );
  const client = useMemo(
    () => createRampClient({ peer, xochi: leg, store, commandTimeoutMs: 180_000 }),
    [peer, leg, store],
  );
  const held = leg.preview(snapshot.operation_id);
  const preview =
    held?.receive.asset.kind === "crypto" &&
    held.receive.asset.asset_id === (asset.kind === "crypto" ? asset.asset_id : undefined) &&
    held.receive.asset.chain_id === (asset.kind === "crypto" ? asset.chain_id : undefined) &&
    held?.recipient === recipient &&
    held.settlement === settlement
      ? held
      : undefined;
  async function act(action: RampAction) {
    if (lock.current) return;
    lock.current = true;
    setPending(action);
    setNote("");
    // Saved before the first quote: a failure or a reload keeps the mode. The
    // recipient's address is not kept; the form asks for it again.
    if (action === "approve_route" || action === "recover_route")
      saveRampMove(snapshot.operation_id, {
        settlement,
        payee: settlement === "stealth" ? recipientKind : "own",
        ...(target ? { to: target.key } : {}),
      });
    try {
      const context = (s: RampSnapshot) => ({
        expected_revision: s.revision,
        idempotency_key: crypto.randomUUID(),
      });
      const current = snapshot.xochi
        ? snapshot
        : await client.offerRoute(snapshot.operation_id, context(snapshot));
      onSnapshot(current);
      const next = await client.recover(current.operation_id, "xochi", action, context(current));
      onSnapshot(next);
    } catch {
      setNote(
        action === "execute_route" || action === "check_status"
          ? "Move not verified. Check its status; don’t start another."
          : action === "skip_route"
            ? "Not saved. Try again."
            : "No quote. Nothing moved. Try again.",
      );
    } finally {
      lock.current = false;
      setPending(undefined);
    }
  }
  useEffect(() => {
    if (busy || !snapshot.xochi || !["processing", "in_doubt"].includes(snapshot.xochi.state))
      return;
    const status = routeMachineStatus(intent);
    if (status.state === snapshot.xochi.state || !["completed", "failed"].includes(status.state))
      return;
    void act("check_status");
  }, [busy, snapshot, intent.status, intent.receipt.phase]);

  // --- What the card shows ---
  const state = snapshot.xochi?.state;
  const record =
    state === "processing" || state === "in_doubt" || state === "completed"
      ? (findOnrampRoute(wallet, snapshot.operation_id, received) ?? restored)
      : undefined;
  const recordToken = record && listedTokenInfo(record.data.toToken, record.data.toChainId);
  const arriving =
    preview ??
    (intent.quote && target ? { receive: { asset, atomic: intent.quote.toAmount } } : undefined);
  const shown: MoveTarget | undefined =
    record && recordToken
      ? {
          symbol: recordToken.symbol,
          chainId: record.data.toChainId,
          ...(record.data.toAmount
            ? { amount: formatUnits(BigInt(record.data.toAmount), recordToken.decimals) }
            : {}),
        }
      : target
        ? {
            symbol: target.token.symbol,
            chainId: target.chainId,
            ...(arriving ? { amount: moneyAmount(arriving.receive as RampMoney) } : {}),
          }
        : undefined;
  const asked = pending === "execute_route";
  const funded = hasPaymentProgress(intent.status, intent.substatus);
  const [movingSince, setMovingSince] = useState<number>();
  useEffect(() => {
    // A move picked up after a reload counts from its own record, never an earlier try's.
    const started = restored?.id === intent.intentId ? restored?.timestamp : undefined;
    if (funded) setMovingSince((since) => since ?? started ?? Date.now());
    else if (asked) setMovingSince(undefined);
  }, [funded, asked, restored, intent.intentId]);
  const expectedSeconds = intent.quote?.expectedFillSeconds ?? record?.data.expectedFillSeconds;
  const slowAt =
    movingSince === undefined ? undefined : movingSince + fillOverdueThresholdMs(expectedSeconds);
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    setSlow(slowAt !== undefined && Date.now() >= slowAt);
    if (slowAt === undefined || Date.now() >= slowAt) return;
    const timer = setTimeout(() => setSlow(true), slowAt - Date.now());
    return () => clearTimeout(timer);
  }, [slowAt]);
  let progress: MoveProgress | undefined;
  if (asked || (state === "processing" && intent.status !== "idle")) {
    // One network has no bridge between sending and arriving.
    const steps = shown?.chainId === 8453 ? 2 : 3;
    progress = funded
      ? {
          steps,
          step: intent.status === "settling" ? steps - 1 : 1,
          state: slow ? "slow" : "running",
          label: slow ? "Slower than usual" : "Moving",
          time:
            movingSince === undefined ? undefined : (
              <Elapsed since={movingSince} of={quotedFillWindowMs(expectedSeconds) ?? null} />
            ),
        }
      : {
          steps,
          step: 0,
          state: asked || intent.awaitingPull ? "waiting" : "running",
          label: asked || intent.awaitingPull ? "Confirm in wallet" : "Sending",
        };
  }
  const stealthSetup = settlement === "stealth" && recipientKind === "own" && !stealth.metaAddress;
  const routesLoading = routesState !== "live" && routesState !== "failed";
  let setup: MainButton | undefined;
  let setupNote: string | undefined;
  if (!sameWallet) {
    setupNote = "Bought with another wallet.";
    const connect = openConnectModal ?? openAccountModal;
    if (connect) setup = { label: `Connect ${truncateAddress(wallet)}`, onClick: () => connect() };
  } else if (chainId !== 8453)
    setup = {
      label: "Switch wallet to Base",
      disabled: switching,
      onClick: () => switchChain({ chainId: 8453 }),
    };
  else if (stealthSetup) {
    setupNote = "Your signature controls Stealth funds. Sign only on xochi.fi.";
    setup = {
      label: "Set up Stealth",
      disabled: stealth.isLoading,
      onClick: () => void stealth.initializeKeys(),
    };
  } else if (!target)
    setupNote =
      state !== undefined && !["not_started", "failed", "action_required"].includes(state)
        ? undefined
        : routesLoading
          ? "Loading networks…"
          : settlement === "stealth"
            ? "Stealth can’t reach a network right now. Your USDC stays in your wallet."
            : "No move available right now. Your USDC stays in your wallet.";
  const someoneElse = settlement === "stealth" && recipientKind === "other";
  const choose = (next: "public" | "stealth"): void => {
    setSettlement(next);
    setMetaInput("");
    setRecipientKind("own");
  };
  const form = (
    <div className="move-form">
      {targets.length > 0 && (
        <label className="flow-line move-form__to">
          <span>Move to</span>
          {target && <TokenMark symbol={target.token.symbol} chainId={target.chainId} />}
          <select
            aria-label="Move to"
            value={target?.key ?? ""}
            disabled={busy}
            onChange={(e) => setTargetKey(e.target.value)}
          >
            {targets.map((t) => (
              <option key={t.key} value={t.key}>
                {tokenLabel(t.token.symbol)} on {chainName(t.chainId)}
              </option>
            ))}
          </select>
        </label>
      )}
      {/* What the choice shows to whom, behind its (i): the form stays short. */}
      <div className="move-form__privacy">
        <Choice
          label="Privacy"
          value={settlement}
          disabled={busy}
          options={[
            { value: "public", label: "Public", icon: modeIcon("Public") },
            { value: "stealth", label: "Stealth", icon: modeIcon("Stealth") },
          ]}
          onChange={choose}
        />
        <InfoPopover label="What it shows">
          <p>
            {settlement === "stealth"
              ? "Recipient hidden, except from Xochi. Funding, amount and timing stay visible."
              : "Recipient and amount visible."}
          </p>
        </InfoPopover>
      </div>
      {settlement === "stealth" && (
        <>
          <Choice
            label="Recipient"
            value={recipientKind}
            disabled={busy}
            options={[
              { value: "own", label: "Me" },
              { value: "other", label: "Someone else" },
            ]}
            onChange={(next) => {
              setRecipientKind(next);
              setMetaInput("");
            }}
          />
          {someoneElse &&
            (checked.ok ? (
              <AddressValue value={checked.recipient.encoded} label="Stealth address" boxed>
                <IconButton
                  label="Clear Stealth address"
                  disabled={busy}
                  onClick={() => setMetaInput("")}
                >
                  <CloseIcon />
                </IconButton>
              </AddressValue>
            ) : (
              <label className="move-form__address">
                <span className="sr-only">Recipient’s Stealth address</span>
                <input
                  value={metaInput}
                  onChange={(e) => setMetaInput(e.target.value)}
                  placeholder="st:eth:0x…"
                  autoComplete="off"
                  spellCheck={false}
                  disabled={busy}
                />
                {metaInput.trim() !== "" && <span role="alert">{checked.error}</span>}
              </label>
            ))}
        </>
      )}
    </div>
  );
  const hash =
    snapshot.xochi?.transaction_hash ??
    record?.data.settlementTxHash ??
    record?.data.receivingTxHash ??
    undefined;
  return (
    <RampRouteSteps
      snapshot={snapshot}
      rail={rail}
      received={received}
      target={shown}
      mode={settlement === "stealth" ? "Stealth" : "Public"}
      recipientValue={someoneElse && checked.ok ? checked.recipient.encoded : undefined}
      preview={preview}
      pending={pending}
      setup={setup}
      setupNote={setupNote}
      quoteDisabled={!authorized}
      form={form}
      formReady={!!target && (settlement === "public" || !!meta)}
      progress={progress}
      authorize={
        intent.awaitingPull
          ? { label: "Authorize", disabled: intent.isSigningPull, onClick: intent.signPull }
          : undefined
      }
      claim={claimInApp ? { note: CLAIM_IN_XOCHI_APP } : { onOpen: openClaim }}
      payeeOther={someoneElse}
      transaction={
        hash && shown
          ? {
              chainId: record?.data.settlementChainId ?? Number(shown.chainId),
              hash,
            }
          : undefined
      }
      note={note}
      onAction={(action) => void act(action)}
      onDone={onDone}
    />
  );
}

/** Two choices side by side: native radios, so arrow keys and names come free. */
function Choice<T extends string>({
  label,
  value,
  options,
  disabled,
  onChange,
}: {
  label: string;
  value: T;
  options: readonly { value: T; label: string; icon?: ReactNode }[];
  disabled?: boolean;
  onChange(value: T): void;
}) {
  const name = useId();
  return (
    <div className="choice" role="radiogroup" aria-label={label}>
      {options.map((option) => (
        <label key={option.value} className="choice__option">
          <input
            type="radio"
            className="sr-only"
            name={name}
            checked={value === option.value}
            disabled={disabled}
            onChange={() => onChange(option.value)}
          />
          {option.icon}
          {option.label}
        </label>
      ))}
    </div>
  );
}
