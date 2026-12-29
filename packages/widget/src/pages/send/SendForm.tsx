import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import { useAccount, useConfig } from "wagmi";
import { useConnectModal } from "@rainbow-me/rainbowkit";
import { tokenLabel, getExplorerTxUrl, type SelectableChainId } from "@xochi/client";
import { usePrices } from "../../hooks/usePrices.js";
import { usePublicBalances } from "../../hooks/usePublicBalances.js";
import { formatBalance, formatTokenAmount } from "../../utils/format.js";
import {
  chainName,
  checkAddressSend,
  checkSendAmount,
  defaultSendChain,
  defaultSendToken,
  sendChainIds,
  sendTokens,
  type AddressSendDraft,
  type AddressSendErrors,
} from "./addressSend.js";
import { useAddressSend } from "./useAddressSend.js";

import type { SwapPrefill } from "../trade/SwapPanel.js";
import { TokenSelector } from "../trade/Selectors.js";
import type { SendDestinationKind } from "../trade/WidgetTabs.js";
import { useCapabilities } from "../../hooks/useCapabilities.js";
import { useLocalSends } from "../../hooks/useLocalSends.js";
import { useSendRecipient } from "./useSendRecipient.js";
import { AmountSlider } from "../../components/AmountSlider.js";
import { RecipientChip } from "./RecipientChip.js";
import { parseStealthMetaAddress } from "./stealthRecipient.js";
import { MODE_META, SHIELDED_DEPOSIT_NOTE } from "../trade/settlementCopy.js";
import type { SendRetryDraft } from "./sendRetry.js";
import { SHIELDED_DESCRIPTION } from "./sendCopy.js";
import { modeIcon } from "../../components/SettlementIcons.js";
import { useLook } from "../../hooks/useLook.js";
import { stealthSendDestinations } from "./stealthSend.js";
import { ScanRecipient } from "./ScanRecipient.js";
import { RecentRecipients } from "./RecentRecipients.js";
import { STEALTH_SEND_COPY } from "./stealth/copy.js";
import { StealthInvite } from "./StealthInvite.js";
import { rememberRecipient } from "../../lib/recipient/recent.js";
import type { ResolvedRecipient } from "../../lib/recipient/index.js";
import { AddressValue } from "../../components/AddressValue.js";
import { IconLink } from "../../components/Icons.js";
import { ModeTag, TokenMark } from "../../components/Marks.js";
import { InfoTip } from "../../components/InfoTip.js";

type SettlementOrder = Omit<SwapPrefill, "nonce">;
/** Send offers every token it lists: no quote route decides one. */
const AVAILABLE = { state: "available" } as const;
const LAST_ASSET_KEY = "xochi:send:last-asset";

function lastAsset(chainId: number) {
  try {
    const address = localStorage.getItem(LAST_ASSET_KEY);
    return (
      sendTokens(chainId).find((token) => token.address === address) ?? defaultSendToken(chainId)
    );
  } catch {
    return defaultSendToken(chainId);
  }
}

interface SendFormProps {
  initialChain?: number;
  retry?: SendRetryDraft;
  onEditRetry?: () => void;
  active?: boolean;
  /** Hosted wallet UI delegates the connect prompt to the embedding page. */
  onConnectRequest?: () => void;
  destinations: readonly SendDestinationKind[];
  onQuote: (order: SettlementOrder, recipient: ResolvedRecipient) => void;
}

/** Every digit the token has: review shows the amount exactly, never rounded. */
const exact = (amount: bigint, decimals: number): string =>
  formatTokenAmount(amount, decimals, decimals);

export function SendForm(props: SendFormProps) {
  const { address } = useAccount();
  return <WalletSendForm key={`${address?.toLowerCase()}:${props.retry?.nonce}`} {...props} />;
}

function WalletSendForm({
  onConnectRequest,
  initialChain: requestedChain,
  retry,
  onEditRetry,
  active = true,
  destinations,
  onQuote,
}: SendFormProps) {
  const id = useId();
  const look = useLook();
  const [recoveryHash, setRecoveryHash] = useState<string | null>(null);
  const config = useConfig();
  const { isConnected, address } = useAccount();
  const { openConnectModal } = useConnectModal();
  const connectWallet = onConnectRequest ?? openConnectModal;
  const { readBalanceOf, isLoading, isError } = usePublicBalances();
  const { livePrices } = usePrices();
  const send = useAddressSend();

  const chainIds = useMemo(() => sendChainIds(config.chains.map((c) => c.id)), [config.chains]);
  const initialChain = defaultSendChain(chainIds, retry?.fromChainId ?? requestedChain);
  const retryToken =
    retry &&
    sendTokens(initialChain).find(
      (asset) => asset.address.toLowerCase() === retry.fromToken.toLowerCase(),
    );
  const [draft, setDraft] = useState<AddressSendDraft>(() => ({
    chainId: initialChain,
    tokenAddress: retryToken?.address ?? lastAsset(initialChain)?.address ?? "",
    amount:
      retry && retryToken && /^\d+$/.test(retry.fromAmount)
        ? exact(BigInt(retry.fromAmount), retryToken.decimals)
        : "",
    recipient: "",
  }));
  const [attempted, setAttempted] = useState(false);
  const [input, setInput] = useState(retry?.input ?? "");
  const [pasteError, setPasteError] = useState("");
  const [stealthChosen, setStealthChosen] = useState(false);
  const [reviewedRecipient, setReviewedRecipient] = useState<ResolvedRecipient>();
  const [selectedDestination, setSelectedDestination] = useState<number | undefined>(
    retry?.toChainId,
  );
  const history = useLocalSends();
  const { capabilities, state: capabilityState } = useCapabilities();

  const tokensByChain = useMemo(
    () => new Map(chainIds.map((chain) => [chain, sendTokens(chain)])),
    [chainIds],
  );
  const token = sendTokens(draft.chainId).find(
    (t) => t.address.toLowerCase() === draft.tokenAddress.toLowerCase(),
  );
  const balance = token ? readBalanceOf(draft.chainId, token.address) : null;
  const [lookupAttempt, setLookupAttempt] = useState(0);
  const lookup = useSendRecipient(input, draft.chainId, lookupAttempt);
  const recipient = lookup.status === "resolved" ? lookup.recipient : undefined;
  const supportsPublic = destinations.includes("address");
  const recipientHint = !destinations.includes("stealth")
    ? "Address, ENS, .wei or .gwei"
    : supportsPublic
      ? "Address, name or Stealth address"
      : "Stealth address, or a wallet set up for Stealth";
  const hintBehindInfo = look === "candidate-d" && !destinations.includes("stealth");
  const wantsStealth = stealthChosen || retry?.mode === "Stealth";
  const privacy = recipient?.shieldedAlias
    ? "Shielded"
    : wantsStealth || (recipient?.stealthMetaAddress && (!recipient.address || !supportsPublic))
      ? "Stealth"
      : "Public";
  const displayedMode = recipient ? privacy : (retry?.mode ?? privacy);
  const retryMismatch =
    retry &&
    recipient &&
    (privacy !== retry.mode || (retry.mode === "Stealth" && !recipient.stealthMetaAddress));
  const networkMismatch =
    privacy === "Public" && lookup.status === "resolved" && lookup.networkMismatch;
  const isZero = recipient?.address === "0x0000000000000000000000000000000000000000";
  const contract =
    recipient?.address && token && recipient.address.toLowerCase() === token.address.toLowerCase();
  /** They have Stealth, but not one we can read: never their public address instead. */
  const unreadable = !!recipient?.stealthUnreadable;
  /** No mode pays them, so none is shown beside the refusal. */
  const refused = unreadable && !contract;
  const permitted = destinations.includes(privacy === "Stealth" ? "stealth" : "address");
  const stealthChains =
    privacy === "Stealth" && token
      ? stealthSendDestinations(capabilities, capabilityState, draft.chainId, token.symbol)
      : [];
  const destination =
    privacy === "Shielded"
      ? 1
      : privacy === "Public"
        ? draft.chainId
        : selectedDestination !== undefined && stealthChains.includes(selectedDestination)
          ? selectedDestination
          : stealthChains.includes(draft.chainId)
            ? draft.chainId
            : stealthChains[0];
  const canRoute =
    privacy === "Public" ||
    (privacy === "Stealth"
      ? !!recipient?.stealthMetaAddress && destination !== undefined
      : capabilityState === "live" &&
        capabilities.routes?.some(
          (route) =>
            route.origin.chainId === draft.chainId &&
            route.origin.token === token?.symbol &&
            route.destination.kind === "zk_money" &&
            route.destination.token === "DAI" &&
            route.privacyModes.includes("public"),
        ) === true);
  const check = checkAddressSend(
    { ...draft, recipient: recipient?.address ?? "" },
    { chainIds, balance },
  );
  const amountCheck = token ? checkSendAmount(draft.amount, token, balance) : null;
  /** The amount in the field, whatever the balance: where the slider's thumb stands. */
  const typed = token ? checkSendAmount(draft.amount, token, null) : null;
  const errors: AddressSendErrors = attempted && !check.ok ? check.errors : {};
  const update = (patch: Partial<AddressSendDraft>): void => {
    onEditRetry?.();
    setDraft((d) => ({ ...d, ...patch }));
  };
  const { phase } = send;
  const dispatchedHash = phase.step === "sent" ? phase.hash : undefined;
  useEffect(() => {
    if (dispatchedHash && reviewedRecipient) rememberRecipient(reviewedRecipient);
  }, [dispatchedHash, reviewedRecipient]);

  const onChain = (next: number): void => {
    const same = sendTokens(next).find((t) => t.symbol === token?.symbol) ?? defaultSendToken(next);
    update({ chainId: next, tokenAddress: same?.address ?? "" });
  };
  const onInput = useCallback(
    (next: string) => {
      onEditRetry?.();
      setInput(next);
      setStealthChosen(false);
      setPasteError("");
    },
    [onEditRetry],
  );
  const paste = async () => {
    try {
      onInput((await navigator.clipboard.readText()).trim());
    } catch {
      setPasteError("Paste into To directly");
    }
  };
  const onSubmit = (e: FormEvent): void => {
    e.preventDefault();
    if (!isConnected) {
      connectWallet?.();
      return;
    }
    setAttempted(true);
    if (
      !recipient ||
      isZero ||
      networkMismatch ||
      retryMismatch ||
      contract ||
      unreadable ||
      !permitted ||
      !canRoute ||
      !token ||
      !amountCheck ||
      "error" in amountCheck
    )
      return;
    if (privacy === "Public" && !check.ok) return;
    try {
      localStorage.setItem(LAST_ASSET_KEY, token.address);
    } catch {
      // Asset preference is optional. The transfer checkpoint is independent.
    }
    if (privacy === "Public") {
      if (check.ok) {
        setReviewedRecipient(recipient);
        send.review(check.order);
      }
      return;
    }
    const meta = parseStealthMetaAddress(recipient.stealthMetaAddress ?? "");
    if (destination === undefined) return;
    const destinationToken = sendTokens(destination).find(
      (candidate) => candidate.symbol === (privacy === "Shielded" ? "DAI" : token.symbol),
    );
    if (!destinationToken || (privacy === "Stealth" && !meta.ok)) return;
    onQuote(
      {
        fromChainId: draft.chainId as SelectableChainId,
        toChainId: destination as SelectableChainId,
        fromToken: token.address,
        toToken: destinationToken.address,
        fromAmount: amountCheck.amount.toString(),
        settlement: privacy === "Stealth" ? "stealth" : "public",
        ...(privacy === "Stealth" && meta.ok
          ? { stealthRecipient: meta.recipient }
          : { recipientTag: recipient.shieldedAlias }),
      },
      recipient,
    );
  };

  if (phase.step === "edit") {
    const status = {
      empty: attempted ? "Enter a recipient" : "",
      looking: "Looking up…",
      resolved: "",
      not_found: "Not found",
      expired: "Expired",
      unavailable: "Lookup unavailable",
      invalid: "reason" in lookup ? lookup.reason.replace(/\.$/, "") : "Check the recipient",
    }[lookup.status];
    // On the To line, unless the recipient has it.
    const pasteRefusal = pasteError && (
      <p className="send-note" role="status">
        {pasteError}
      </p>
    );
    const firstTime =
      address &&
      recipient?.address &&
      !history.some(
        (item) =>
          item.status !== "failed" &&
          item.data.recipient.toLowerCase() === recipient.address?.toLowerCase(),
      );
    const canInvite =
      !contract &&
      !unreadable &&
      recipient?.address &&
      recipient.kind !== "address" &&
      !recipient.gatewayAddress &&
      !recipient.stealthMetaAddress &&
      !recipient.shieldedAlias;
    const slides = token !== undefined && balance !== null && balance > 0n;
    // As Swap's From card shows it; the slider and the checks read all of it.
    const hint = (errors.amount || (balance !== null && token)) && (
      <span className="send-field__hint">
        {errors.amount ??
          (token && balance !== null
            ? `Balance ${formatBalance(balance, token.decimals)} ${tokenLabel(token.symbol)}`
            : "")}
      </span>
    );
    const amountLabel = (
      <label className="send-field__label" htmlFor={`${id}-amount`}>
        Amount
      </label>
    );
    return (
      <form
        className="send-form send-form--recipient"
        onSubmit={onSubmit}
        noValidate
        aria-label="Send"
      >
        <div className="send-toolbar">
          <label className="send-field__label" htmlFor={`${id}-to`}>
            To
          </label>
          {!recipient && pasteRefusal}
          {!pasteError && status && (
            <p className="send-note" role="status">
              {status}
            </p>
          )}
          {lookup.status === "unavailable" && (
            <button
              type="button"
              className="send-secondary"
              onClick={() => setLookupAttempt((n) => n + 1)}
            >
              Retry
            </button>
          )}
        </div>
        <div className="send-field__with-action send-input send-input--recipient">
          <input
            id={`${id}-to`}
            className="send-field__control"
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            placeholder="Name or 0x…"
            aria-describedby={!input.trim() && !recipient ? `${id}-stealth-help` : undefined}
            value={input}
            onChange={(e) => onInput(e.target.value)}
            onPaste={(e) => {
              e.preventDefault();
              onInput(e.clipboardData.getData("text").trim());
            }}
            aria-invalid={
              isZero || contract || unreadable || lookup.status === "invalid" ? true : undefined
            }
          />
          <button
            type="button"
            className="send-secondary send-icon-button"
            aria-label="Paste"
            onClick={() => void paste()}
          >
            <svg
              width="18"
              height="18"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              aria-hidden="true"
            >
              <rect x="8" y="2" width="8" height="4" rx="1" />
              <path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2" />
            </svg>
          </button>
          {active && <ScanRecipient onScan={onInput} />}
        </div>
        {!input.trim() && !recipient && (
          <>
            {/* The (i) is named by the hint itself: described by its words alone, read once. */}
            <p className="send-stealth-help" id={hintBehindInfo ? undefined : `${id}-stealth-help`}>
              {look === "candidate-d" && destinations.includes("stealth") ? (
                <>
                  {/* A phone keeps only the (i), on the To line (phone.css). */}
                  <span className="send-stealth-help__text">Paste a Stealth address or name. </span>
                  <InfoTip label="About Stealth names" className="cd-info--inline">
                    <p>Paste a Stealth address or name.</p>
                    <p>Names need Stealth set up by their owner.</p>
                  </InfoTip>
                </>
              ) : hintBehindInfo ? (
                <>
                  {/* The (i) on a phone, the line itself wherever it fits (phone.css). */}
                  <span className="send-stealth-help__text" id={`${id}-stealth-help`}>
                    {recipientHint}
                  </span>
                  <InfoTip label={recipientHint} className="cd-info--inline cd-info--phone">
                    <p>{recipientHint}</p>
                  </InfoTip>
                </>
              ) : (
                recipientHint
              )}
            </p>
            <RecentRecipients onSelect={onInput} />
          </>
        )}
        <div className="send-details">
          {recipient && pasteRefusal}
          {retry && !input && <p className="send-note">Paste the recipient again.</p>}
          {/* It says all of it: no route and no Stealth would repeat it. */}
          {retryMismatch && !unreadable && (
            <p className="send-note">This recipient can't receive with {retry.mode}</p>
          )}
          <div className="send-recipient-announcement" aria-live="polite">
            {recipient && (
              <div className="send-recipient-row">
                <RecipientChip recipient={recipient} />
                {!refused && privacy === "Stealth" && stealthChains.length > 1 ? (
                  <select
                    aria-label="Destination network"
                    className="send-field__control send-chip"
                    value={destination}
                    onChange={(event) => {
                      onEditRetry?.();
                      setSelectedDestination(Number(event.target.value));
                    }}
                  >
                    {stealthChains.map((chain) => (
                      <option key={chain} value={chain}>
                        {chainName(chain)}
                      </option>
                    ))}
                  </select>
                ) : !refused && destination !== undefined && destination !== draft.chainId ? (
                  <span className="send-note">Arrives on {chainName(destination)}</span>
                ) : null}
              </div>
            )}
            {refused && <p className="send-field__error">{STEALTH_SEND_COPY.cantPay}</p>}
            {(recipient || retry) && !refused && (
              <div className="send-mode">
                <strong>
                  {modeIcon(displayedMode)}
                  {displayedMode}
                </strong>
                <p className="send-note">
                  {displayedMode === "Stealth"
                    ? MODE_META.stealth
                    : displayedMode === "Shielded"
                      ? SHIELDED_DESCRIPTION
                      : MODE_META.public}
                </p>
                {displayedMode === "Shielded" && (
                  <p className="send-note">{SHIELDED_DEPOSIT_NOTE}</p>
                )}
              </div>
            )}
            {isZero && <p className="send-field__error">The zero address cannot receive funds</p>}
            {contract && (
              <p className="send-field__error">This is a token contract, not a wallet</p>
            )}
          </div>
          {privacy === "Public" &&
            recipient?.stealthMetaAddress &&
            destinations.includes("stealth") && (
              <button
                type="button"
                className="send-secondary send-mode__action"
                onClick={() => setStealthChosen(true)}
              >
                Send with Stealth
              </button>
            )}
          {networkMismatch && (
            <p className="send-note">
              This name has a different address on {chainName(draft.chainId)}
            </p>
          )}
          {!contract && !unreadable && recipient && !permitted && (
            <p className="send-note">Unavailable here. Try another recipient.</p>
          )}
          {!contract && !unreadable && !retryMismatch && recipient && permitted && !canRoute && (
            <p className="send-note">No {privacy} route. Try another token or network.</p>
          )}
          {canInvite && !retryMismatch && (
            <p className="send-note send-invite">
              <span>Can't receive Stealth yet</span>
              <StealthInvite key={input} />
            </p>
          )}
          {canInvite && retryMismatch && (
            <p className="send-note send-invite">
              <StealthInvite key={input} />
            </p>
          )}
          {!contract && !unreadable && firstTime && (
            <p className="send-note send-first-time">First time sending here</p>
          )}
        </div>
        {/* With the slider the balance goes beside the label: the form has to fit a small embed. */}
        {slides ? (
          <div className="send-amount-head">
            {amountLabel}
            {hint}
          </div>
        ) : (
          amountLabel
        )}
        <div className="send-field__with-action send-input send-input--amount">
          <input
            id={`${id}-amount`}
            className="send-field__control"
            inputMode="decimal"
            autoComplete="off"
            placeholder="0.00"
            value={draft.amount}
            aria-invalid={errors.amount ? true : undefined}
            onChange={(e) => update({ amount: e.target.value })}
          />
          {token && (
            <TokenSelector
              // Its picker closes when the quote or another tab takes the form's place.
              key={String(active)}
              look={look}
              chainId={token.chainId}
              value={token}
              chainIds={chainIds}
              tokensByChain={tokensByChain}
              classify={() => AVAILABLE}
              onChange={(next) => update({ chainId: next.chainId, tokenAddress: next.address })}
              onChainChange={onChain}
              showChain
              isSource
              wallet={isConnected ? { readBalanceOf, livePrices, isLoading, isError } : undefined}
              amountInputId={`${id}-amount`}
            />
          )}
        </div>
        {slides && (
          <AmountSlider
            // A pick ends a drag: its ends were the last token's.
            key={`${token.chainId}:${token.address}`}
            low={0n}
            high={balance}
            text={draft.amount}
            amount={typed && "amount" in typed ? typed.amount : undefined}
            format={(value) => exact(value, token.decimals)}
            symbol={token.symbol}
            onAmount={(value) => update({ amount: exact(value, token.decimals) })}
            onCancel={(amount) => update({ amount })}
          />
        )}
        {!slides && hint}
        <button
          type="submit"
          className="submit-btn send-cta"
          disabled={
            isConnected &&
            (!!contract ||
              unreadable ||
              !!networkMismatch ||
              !!retryMismatch ||
              isZero ||
              (!!recipient && (!permitted || !canRoute)) ||
              lookup.status === "looking")
          }
        >
          {isConnected ? "Send" : "Connect wallet"}
        </button>
      </form>
    );
  }

  if (phase.step === "blocked")
    return (
      <p className="send-note" role="alert">
        Browser storage unavailable. Restore it before sending: an earlier transfer may be
        unresolved.
      </p>
    );

  const { order } = phase;
  const amountText = exact(order.amount, order.token.decimals);
  const summary = (word?: string, end?: ReactNode) => (
    <div className="send-summary">
      <div className="flow-line">
        <TokenMark symbol={order.token.symbol} chainId={order.chainId as SelectableChainId} />
        <b className="send-review__amount">{amountText}</b>
        {word && <span className="flow-line__word">{word}</span>}
        <ModeTag mode="Public" />
        {end}
      </div>
      <AddressValue value={order.recipient} label="Recipient" boxed />
    </div>
  );

  if (phase.step === "in_doubt") {
    const hash = phase.attempt.hash ?? recoveryHash ?? phase.attempt.candidateHash ?? "";
    return (
      <section className="send-review send-review--transfer" aria-label="Send status unknown">
        <h3>Transfer status unknown</h3>
        {summary()}
        <p role="alert">{phase.notice}</p>
        <label className="send-field">
          <span className="send-field__label">Transaction hash</span>
          <input
            className="send-field__control send-field__control--mono"
            value={hash}
            readOnly={!!phase.attempt.hash}
            onChange={(e) => setRecoveryHash(e.target.value)}
          />
        </label>
        <button type="button" className="send-secondary" onClick={() => void send.reconcile(hash)}>
          Check existing transfer
        </button>
      </section>
    );
  }

  if (phase.step === "sent") {
    const explorer = getExplorerTxUrl(order.chainId as SelectableChainId, phase.hash);
    return (
      <section className="send-review send-review--transfer" aria-label="Send submitted">
        <h3 className={phase.outcome === "confirmed" ? "sr-only" : "send-review__title"}>
          {phase.outcome === "confirmed"
            ? "Sent"
            : phase.outcome === "reverted"
              ? "The transfer failed onchain"
              : "Waiting for confirmation"}
        </h3>
        {summary(
          phase.outcome === "confirmed" ? "sent" : undefined,
          explorer && <IconLink label="View transaction" href={explorer} />,
        )}
        {phase.outcome !== "pending" && (
          <button type="button" className="submit-btn send-cta" onClick={send.reset}>
            New send
          </button>
        )}
      </section>
    );
  }

  const busy = phase.step === "approving" || phase.step === "switching";
  const notice = phase.step === "review" ? phase.notice : undefined;
  return (
    <section className="send-review send-review--transfer" aria-label="Review send">
      {reviewedRecipient && reviewedRecipient.kind !== "address" && (
        <RecipientChip recipient={reviewedRecipient} />
      )}
      {summary()}
      {notice && (
        <p className="send-field__error" role="alert">
          {notice}
        </p>
      )}
      <div className="send-review__actions">
        {send.needsSwitch ? (
          <button
            type="button"
            className="submit-btn send-cta"
            onClick={() => void send.switchNetwork()}
            disabled={busy}
          >
            {phase.step === "switching"
              ? "Switching network…"
              : `Switch to ${chainName(order.chainId)}`}
          </button>
        ) : (
          <button
            type="button"
            className="submit-btn send-cta"
            onClick={() => void send.approve()}
            disabled={busy}
          >
            {phase.step === "approving" ? "Confirm in wallet…" : "Confirm in wallet"}
          </button>
        )}
        <button type="button" className="send-secondary" onClick={send.edit} disabled={busy}>
          Back
        </button>
      </div>
    </section>
  );
}
