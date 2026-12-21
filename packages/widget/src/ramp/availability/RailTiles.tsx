import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { useFocusTrap } from "../../hooks/useFocusTrap.js";
import { useOverlayFrameExtent } from "../../lib/frameExtent.js";
import { railLogo, selectedRailIcon } from "../../assets/rails/index.js";
import { formatRampTime, RAIL_NAMES, type RailCard } from "./model.js";
import { WIDGET_LOOK } from "../../config.js";

const PREVIEW_GAP = 6;
const PREVIEW_CLOSE_DELAY_MS = 300;

interface RailPickerProps {
  title: string;
  guest?: boolean;
  selected?: RailCard;
  /** The live cards behind the summary. Empty means the catalog has not been checked. */
  cards?: RailCard[];
  /** Existing flow status, used as an availability clue without widening the data model. */
  availability?: string;
  unavailable: RailCard[];
  setup?: (close: () => void) => ReactNode;
  choices?: (close: () => void) => ReactNode;
  disabled?: boolean;
}

function RailLogo({ id }: { id: string }) {
  const logo = railLogo(id);
  if (!logo) return <span className="ramp-tile__icon-slot" aria-hidden="true" />;
  return (
    <span
      className="ramp-tile__icon-slot ramp-tile__logo"
      style={
        {
          "--rail-logo": `url("${logo.light}")`,
          "--rail-icon-dim": selectedRailIcon(logo.brandColor, "#12121a"),
          "--rail-icon-dark": selectedRailIcon(logo.brandColor, "#080808"),
          "--rail-icon-light": selectedRailIcon(logo.brandColor, "#f5f3ef"),
        } as CSSProperties
      }
      aria-hidden="true"
    />
  );
}

export function RailTileContent({
  id,
  name,
  status,
  selected,
}: {
  id: string;
  name: string;
  status?: string;
  selected?: boolean;
}) {
  return (
    <>
      <RailLogo id={id} />
      <span className="ramp-tile__text">
        <strong className="ramp-tile__name">{name}</strong>
        {status && (
          <span className="ramp-tile__status">
            <small>{status}</small>
          </span>
        )}
      </span>
      {selected && (
        <span className="ramp-tile__check" aria-hidden="true">
          ✓
        </span>
      )}
    </>
  );
}

export function RailPicker(props: RailPickerProps) {
  return WIDGET_LOOK === "candidate-d" ? (
    <CandidateDRailPicker {...props} />
  ) : (
    <ClassicRailPicker {...props} />
  );
}

/** Classic stays byte-for-byte equivalent in behavior and rendered structure. */
function ClassicRailPicker({
  title,
  guest,
  selected,
  unavailable,
  setup,
  choices,
  disabled,
}: RailPickerProps) {
  const [open, setOpen] = useState(false);
  const titleId = useId();
  const canOpen = !disabled && Boolean(choices || setup || unavailable.length);
  const close = () => setOpen(false);
  useEffect(() => {
    if (!canOpen) setOpen(false);
  }, [canOpen]);

  if (guest) {
    const rails = Object.keys(RAIL_NAMES);
    const logos = rails.filter((id) => railLogo(id)).slice(0, 6);
    return (
      <div className="ramp-guest-apps" role="img" aria-label={Object.values(RAIL_NAMES).join(", ")}>
        {logos.map((id) => (
          <RailLogo key={id} id={id} />
        ))}
        <span aria-hidden="true">+{rails.length - logos.length}</span>
      </div>
    );
  }

  return (
    <>
      <button
        type="button"
        className="prefs-row ramp-picker__trigger"
        aria-label={selected ? `${title} ${selected.name}` : title}
        aria-haspopup="dialog"
        aria-expanded={open && canOpen}
        aria-disabled={!canOpen}
        onClick={(event) => {
          if (!canOpen) return;
          event.currentTarget.focus();
          setOpen(true);
        }}
      >
        <span>{title}</span>
        {selected && (
          <span className="prefs-row-value ramp-picker__value">
            <RailLogo id={selected.id} />
            {selected.name}
          </span>
        )}
        {canOpen && (
          <svg className="prefs-chevron" viewBox="0 0 16 16" aria-hidden="true">
            <path d="M6 3l5 5-5 5" />
          </svg>
        )}
      </button>
      <RailPickerSheet
        open={open && canOpen}
        title={title}
        unavailable={unavailable}
        setup={setup}
        choices={choices}
        close={close}
        titleId={titleId}
      />
    </>
  );
}

/** `counted`: the row already states its counts, so no "+N" badge competes with them. */
function ProviderStack({
  ids,
  total,
  counted,
}: {
  ids: string[];
  total: number;
  counted: boolean;
}) {
  const logos = ids.filter((id) => railLogo(id)).slice(0, 6);
  return (
    <span className="ramp-provider-stack" aria-hidden="true">
      {logos.map((id) => (
        <RailLogo key={id} id={id} />
      ))}
      {!counted && total > logos.length && (
        <span className="ramp-provider-stack__more">+{total - logos.length}</span>
      )}
    </span>
  );
}

function availabilityClue(guest: boolean | undefined, availability: string | undefined): string {
  if (guest) return "Connect wallet to check offers for this amount.";
  if (availability) return availability.endsWith(".") ? availability : `${availability}.`;
  return "Availability comes from the latest Peer check.";
}

function CandidateDRailPicker({
  title,
  guest,
  selected,
  cards = [],
  availability,
  unavailable,
  setup,
  choices,
  disabled,
}: RailPickerProps) {
  const catalog = Object.entries(RAIL_NAMES).map(([id, name]) => ({ id, name }));
  const shown = cards.length ? cards : catalog;
  const ids = shown.map(({ id }) => id);
  const names = shown.map(({ name }) => name);
  const availableCount = cards.filter((card) => card.selectable).length;
  const setupCount = cards.filter((card) => card.state === "setup_required").length;
  const unavailableCount = cards.length - availableCount - setupCount;
  const summary = selected
    ? selected.name
    : cards.length
      ? [
          availableCount ? `${availableCount} offer${availableCount === 1 ? "" : "s"}` : undefined,
          setupCount ? `${setupCount} setup` : undefined,
          unavailableCount ? `${unavailableCount} unavailable` : undefined,
        ]
          .filter(Boolean)
          .join(" · ")
      : guest
        ? "Check after connect"
        : (availability ?? `${catalog.length} supported`);
  const previewSummary = cards.length ? summary : `${catalog.length} supported`;
  const clue = availabilityClue(guest, availability);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [place, setPlace] = useState<{ x: number; y: number } | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const preview = useRef<HTMLDivElement>(null);
  const leaving = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const titleId = useId();
  const previewId = `${titleId}-preview`;
  const canOpen = !disabled;

  const stay = useCallback(() => clearTimeout(leaving.current), []);
  const closePreview = useCallback(() => {
    setPreviewOpen(false);
    setPlace(null);
  }, []);
  const leaveSoon = useCallback(() => {
    clearTimeout(leaving.current);
    leaving.current = setTimeout(closePreview, PREVIEW_CLOSE_DELAY_MS);
  }, [closePreview]);
  const closeDialog = () => setDialogOpen(false);

  useEffect(() => stay, [stay]);
  useEffect(() => {
    if (canOpen) return;
    setDialogOpen(false);
    closePreview();
  }, [canOpen, closePreview]);
  useEffect(() => {
    if (!previewOpen || dialogOpen) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      closePreview();
    };
    document.addEventListener("keydown", escape, true);
    return () => document.removeEventListener("keydown", escape, true);
  }, [previewOpen, dialogOpen, closePreview]);
  useLayoutEffect(() => {
    if (!previewOpen || !trigger.current || !preview.current) return;
    const at = trigger.current.getBoundingClientRect();
    const box = preview.current.getBoundingClientRect();
    let y = at.top - PREVIEW_GAP - box.height;
    if (y < PREVIEW_GAP) y = at.bottom + PREVIEW_GAP;
    const x = Math.max(
      PREVIEW_GAP,
      Math.min(window.innerWidth - PREVIEW_GAP - box.width, at.left + at.width / 2 - box.width / 2),
    );
    setPlace({ x, y });
  }, [previewOpen]);

  const hover = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (!canOpen || event.pointerType === "touch") return;
    stay();
    setPreviewOpen(true);
  };

  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="prefs-row ramp-picker__trigger ramp-picker__trigger--providers"
        aria-label={`${title}: ${names.join(", ")}. ${clue}`}
        aria-haspopup="dialog"
        aria-expanded={dialogOpen && canOpen}
        aria-disabled={!canOpen}
        aria-describedby={previewOpen ? previewId : undefined}
        onFocus={() => {
          if (canOpen) setPreviewOpen(true);
        }}
        onBlur={(event) => {
          if (!preview.current?.contains(event.relatedTarget as Node | null)) closePreview();
        }}
        onPointerMove={hover}
        onPointerLeave={(event) => {
          if (event.pointerType !== "touch") leaveSoon();
        }}
        onClick={(event) => {
          if (!canOpen) return;
          event.currentTarget.focus();
          stay();
          closePreview();
          setDialogOpen(true);
        }}
      >
        <span className="sr-only">{title}</span>
        <ProviderStack ids={ids} total={shown.length} counted={!selected && cards.length > 0} />
        <span className="ramp-picker__provider-summary">{summary}</span>
        <svg className="prefs-chevron" viewBox="0 0 16 16" aria-hidden="true">
          <path d="M6 3l5 5-5 5" />
        </svg>
      </button>
      {previewOpen &&
        !dialogOpen &&
        createPortal(
          <div
            ref={preview}
            id={previewId}
            role="tooltip"
            className="ramp-provider-preview"
            onPointerEnter={stay}
            onPointerLeave={leaveSoon}
            style={{
              left: `${String(place?.x ?? 0)}px`,
              top: `${String(place?.y ?? 0)}px`,
              visibility: place === null ? "hidden" : "visible",
            }}
          >
            <strong>{previewSummary}</strong>
            <span>{names.join(", ")}</span>
            <small>{clue}</small>
          </div>,
          document.body,
        )}
      <RailPickerSheet
        open={dialogOpen && canOpen}
        title={title}
        unavailable={unavailable}
        setup={setup}
        choices={choices}
        close={closeDialog}
        titleId={titleId}
        catalog={choices || setup || unavailable.length ? undefined : catalog}
        catalogStatus={clue}
      />
    </>
  );
}

function RailPickerSheet({
  open,
  title,
  unavailable,
  setup,
  choices,
  close,
  titleId,
  catalog,
  catalogStatus,
}: Pick<RailPickerProps, "title" | "unavailable" | "setup" | "choices"> & {
  open: boolean;
  close: () => void;
  titleId: string;
  catalog?: { id: string; name: string }[];
  catalogStatus?: string;
}) {
  const trap = useFocusTrap<HTMLDivElement>(open);
  const sheet = useRef<HTMLDivElement>(null);
  useOverlayFrameExtent(open, trap, sheet);
  if (!open) return null;
  return createPortal(
    <div
      className="prefs-overlay"
      ref={trap}
      onClick={(event) => {
        if (event.target === event.currentTarget) close();
      }}
      onKeyDown={(event) => {
        if (event.defaultPrevented) return;
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          close();
          return;
        }
        if (!(event.target instanceof HTMLButtonElement) || !event.target.matches(".ramp-tile"))
          return;
        const options = Array.from(
          event.currentTarget.querySelectorAll<HTMLButtonElement>(".ramp-tile:not(:disabled)"),
        );
        const index = options.indexOf(event.target);
        let next: number;
        switch (event.key) {
          case "ArrowUp":
          case "ArrowLeft":
            next = (index - 1 + options.length) % options.length;
            break;
          case "ArrowDown":
          case "ArrowRight":
            next = (index + 1) % options.length;
            break;
          case "Home":
            next = 0;
            break;
          case "End":
            next = options.length - 1;
            break;
          default:
            return;
        }
        event.preventDefault();
        options[next]?.focus();
      }}
    >
      <div
        ref={sheet}
        className="prefs-sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
      >
        <div className="prefs-header ramp-picker__header">
          <span aria-hidden="true" />
          <h2 className="prefs-title" id={titleId}>
            {title}
          </h2>
          <button type="button" className="prefs-icon-btn" onClick={close} aria-label="Close">
            <svg viewBox="0 0 16 16" aria-hidden="true">
              <path d="M3 3l10 10M13 3L3 13" />
            </svg>
          </button>
        </div>
        <div className="prefs-list ramp-picker__list">
          {choices && (
            <div role="group" aria-labelledby={titleId} className="ramp-tile-grid">
              {choices(close)}
            </div>
          )}
          {setup && (
            <div className="ramp-picker__setup">
              <p className="send-note">Setup required</p>
              <div className="ramp-tile-grid">{setup(close)}</div>
            </div>
          )}
          {unavailable.length > 0 && (
            // Candidate D keeps it collapsed: a long list must not make the
            // frame-sized sheet scroll. Classic is unchanged.
            <details
              className="ramp-picker__unavailable"
              open={(WIDGET_LOOK !== "candidate-d" && !choices && !setup) || undefined}
            >
              <summary>
                {WIDGET_LOOK === "candidate-d"
                  ? `Unavailable apps (${String(unavailable.length)})`
                  : "Unavailable apps"}
              </summary>
              <UnavailableRails cards={unavailable} />
            </details>
          )}
          {catalog && <CatalogRails rails={catalog} status={catalogStatus} />}
        </div>
      </div>
    </div>,
    document.body,
  );
}

function CatalogRails({
  rails,
  status,
}: {
  rails: { id: string; name: string }[];
  status?: string;
}) {
  return (
    <section className="ramp-provider-catalog" aria-label="Supported apps">
      {status && <p className="send-note">{status}</p>}
      <ul>
        {rails.map((rail) => (
          <li key={rail.id}>
            <RailLogo id={rail.id} />
            <span>{rail.name}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function RailChoice({
  card,
  name,
  status,
  selected,
  disabled,
  onSelect,
}: {
  card: RailCard;
  name: string;
  status?: string;
  selected: boolean;
  disabled?: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      className="ramp-tile"
      style={{ "--rail-brand": railLogo(card.id)?.brandColor } as CSSProperties}
      aria-label={name}
      aria-description={status ?? card.status}
      aria-pressed={selected}
      disabled={disabled}
      onClick={onSelect}
    >
      <RailTileContent
        id={card.id}
        name={name}
        status={status ?? card.status}
        selected={selected}
      />
    </button>
  );
}

const SHORT_REASONS: Record<RailCard["state"], string> = {
  available: "",
  setup_required: "Set up in Peer",
  temporarily_unavailable: "No offer",
  not_supported: "Unsupported",
  availability_unknown: "Unconfirmed",
  expired: "Expired",
};

function UnavailableRails({ cards }: { cards: RailCard[] }) {
  if (!cards.length) return null;
  const unconfirmed = cards.filter((card) => card.state === "availability_unknown");
  return (
    <section className="ramp-unavailable" aria-label="Unavailable apps">
      {unconfirmed.length > 0 && (
        <details>
          <summary>
            <span>Unconfirmed: {unconfirmed.map((card) => card.name).join(", ")}</span>
            <small className="ramp-unavailable__reason">Not confirmed by Peer yet</small>
          </summary>
          <ul>
            {unconfirmed.map((card) => (
              <li key={card.id}>
                <strong>{card.name}</strong> {card.reason}
              </li>
            ))}
          </ul>
        </details>
      )}
      {cards
        .filter((card) => card.state !== "availability_unknown")
        .map((card) => (
          <details key={card.id}>
            <summary>
              <RailLogo id={card.id} />
              <strong>{card.name}</strong>
              <span>{SHORT_REASONS[card.state]}</span>
              {card.retryAfter && <span>Retry after {formatRampTime(card.retryAfter)}</span>}
            </summary>
            <p>
              <strong>{card.status}.</strong> {card.reason}
            </p>
            {card.next && <p>{card.next}</p>}
          </details>
        ))}
    </section>
  );
}
