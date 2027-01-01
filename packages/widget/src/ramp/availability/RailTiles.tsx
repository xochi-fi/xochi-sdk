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
import { Chevron } from "../../components/Chevron.js";
import { CheckIcon } from "../../components/Icons.js";
import { RailMark } from "../../components/Marks.js";
import { RailLogo } from "../../components/RailLogo.js";
import { railLogo } from "../../assets/rails/index.js";
import { RAIL_NAMES, type RailCard } from "./model.js";
import { useLook } from "../../hooks/useLook.js";

const PREVIEW_GAP = 6;
const PREVIEW_CLOSE_DELAY_MS = 300;

interface RailPickerProps {
  title: string;
  guest?: boolean;
  selected?: Pick<RailCard, "id" | "name">;
  /** The live cards behind the summary. Empty means the catalog has not been checked. */
  cards?: RailCard[];
  /** The apps named before any card is read; every known app when absent. */
  apps?: readonly string[];
  /** Existing flow status, used as an availability clue without widening the data model. */
  availability?: string;
  unavailable: RailCard[];
  setup?: (close: () => void) => ReactNode;
  choices?: (close: () => void) => ReactNode;
  disabled?: boolean;
  /** Cash out: the chosen app's logo alone, inline, and a sheet of logos over names. */
  compact?: boolean;
  /** The app just changed by itself: the compact trigger is ringed. */
  switched?: boolean;
  onOpen?: () => void;
}

const compactClass = (switched?: boolean): string =>
  switched ? "cash-line__app cash-line--switched" : "cash-line__app";

/** The compact trigger: the app's logo (its name without one), or the title before a choice. */
function CompactValue({ title, selected }: Pick<RailPickerProps, "title" | "selected">) {
  return (
    <>
      {selected ? <RailMark id={selected.id} label={selected.name} /> : title}
      <Chevron />
    </>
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
          <CheckIcon />
        </span>
      )}
    </>
  );
}

export function RailPicker(props: RailPickerProps) {
  return useLook() === "candidate-d" ? (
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
  compact,
  switched,
  onOpen,
}: RailPickerProps) {
  const [open, setOpen] = useState(false);
  const titleId = useId();
  const canOpen = !disabled && Boolean(choices || setup || unavailable.length);
  const close = () => setOpen(false);
  useEffect(() => {
    if (!canOpen) setOpen(false);
  }, [canOpen]);

  if (guest && !compact) {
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
        className={compact ? compactClass(switched) : "prefs-row ramp-picker__trigger"}
        aria-label={selected ? `${title} ${selected.name}` : title}
        aria-haspopup="dialog"
        aria-expanded={open && canOpen}
        aria-disabled={!canOpen}
        onClick={(event) => {
          if (!canOpen) return;
          event.currentTarget.focus();
          setOpen(true);
          onOpen?.();
        }}
      >
        {compact ? (
          <CompactValue title={title} selected={selected} />
        ) : (
          <>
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
          </>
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
        compact={compact}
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
  if (guest) return "Connect to check offers.";
  if (availability) return availability.endsWith(".") ? availability : `${availability}.`;
  return "";
}

function CandidateDRailPicker({
  title,
  guest,
  selected,
  cards = [],
  apps = Object.keys(RAIL_NAMES),
  availability,
  unavailable,
  setup,
  choices,
  disabled,
  compact,
  switched,
  onOpen,
}: RailPickerProps) {
  const catalog = apps.map((id) => ({ id, name: RAIL_NAMES[id] }));
  const shown = cards.length ? cards : catalog;
  const ids = shown.map(({ id }) => id);
  const names = shown.map(({ name }) => name);
  const availableCount = cards.filter((card) => card.selectable).length;
  const setupCount = cards.filter((card) => card.state === "setup_required").length;
  const summary = selected
    ? selected.name
    : cards.length
      ? [
          availableCount ? `${availableCount} offer${availableCount === 1 ? "" : "s"}` : undefined,
          setupCount ? `${setupCount} setup` : undefined,
        ]
          .filter(Boolean)
          .join(" · ")
      : guest
        ? "Connect first"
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
    if (!canOpen || compact || event.pointerType === "touch") return;
    stay();
    setPreviewOpen(true);
  };

  return (
    <>
      <button
        ref={trigger}
        type="button"
        className={
          compact
            ? compactClass(switched)
            : "prefs-row ramp-picker__trigger ramp-picker__trigger--providers"
        }
        aria-label={
          compact && selected
            ? `${title}: ${selected.name}`
            : `${title}: ${names.join(", ")}.${clue ? ` ${clue}` : ""}`
        }
        aria-haspopup="dialog"
        aria-expanded={dialogOpen && canOpen}
        aria-disabled={!canOpen}
        aria-describedby={previewOpen ? previewId : undefined}
        onFocus={() => {
          if (canOpen && !compact) setPreviewOpen(true);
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
          onOpen?.();
        }}
      >
        {compact ? (
          <CompactValue title={title} selected={selected} />
        ) : (
          <>
            <span className="sr-only">{title}</span>
            <ProviderStack ids={ids} total={shown.length} counted={!selected && cards.length > 0} />
            <span className="ramp-picker__provider-summary">{summary}</span>
            <svg className="prefs-chevron" viewBox="0 0 16 16" aria-hidden="true">
              <path d="M6 3l5 5-5 5" />
            </svg>
          </>
        )}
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
            {clue && <small>{clue}</small>}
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
        compact={compact}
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
  compact,
  catalog,
  catalogStatus,
}: Pick<RailPickerProps, "title" | "unavailable" | "setup" | "choices" | "compact"> & {
  open: boolean;
  close: () => void;
  titleId: string;
  catalog?: { id: string; name: string }[];
  catalogStatus?: string;
}) {
  const look = useLook();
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
        <div
          className={`prefs-list ramp-picker__list${compact ? " ramp-picker__list--compact" : ""}`}
        >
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
              open={(look !== "candidate-d" && !choices && !setup) || undefined}
            >
              <summary>Not available yet</summary>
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
  compact,
  onSelect,
}: {
  card: Pick<RailCard, "id"> & Partial<Pick<RailCard, "status">>;
  name: string;
  /** Replaces the card's own status; empty shows the name alone. */
  status?: string;
  selected: boolean;
  disabled?: boolean;
  /** In the compact sheet: a wordmark takes the width its letters need (flow.css). */
  compact?: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      className="ramp-tile"
      data-rail={compact ? card.id : undefined}
      style={{ "--rail-brand": railLogo(card.id)?.brandColor } as CSSProperties}
      aria-label={name}
      aria-description={(status ?? card.status) || undefined}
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

/** Each reason once, then the logos it holds back; an app without a logo shows its name. */
function UnavailableRails({ cards }: { cards: RailCard[] }) {
  const reasons = [...new Set(cards.map((card) => card.reason))];
  return (
    <ul className="ramp-unavailable">
      {reasons.map((reason) => (
        <li key={reason}>
          <span className="ramp-unavailable__reason">{reason}</span>
          <span className="ramp-unavailable__apps">
            {cards
              .filter((card) => card.reason === reason)
              .map((card) => (
                <RailMark key={card.id} id={card.id} label={card.name} />
              ))}
          </span>
        </li>
      ))}
    </ul>
  );
}
