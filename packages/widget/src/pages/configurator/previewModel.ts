/**
 * The preview's host-only vocabulary (xochi-fi/xochi-widget#35, #47): the
 * host-page backdrops and the device widths. A plain module, so the pure code
 * (the configurator URL) and the PreviewStage component read one list each,
 * and a new kind or device reaches both.
 */

import type { EmbedTheme } from "@xochi/widget-lib";

/** The phone viewport the device toggle previews. */
export const PHONE_WIDTH = 390;

/** The host-page backdrops, in toolbar order. */
export const BACKDROP_KINDS = ["light", "dark", "checker", "custom"] as const;
export type BackdropKind = (typeof BACKDROP_KINDS)[number];

/** The host page behind the frame. `custom` is the colour used for `custom`. */
export interface Backdrop {
  kind: BackdropKind;
  custom: string;
}

export const DEFAULT_BACKDROP: Backdrop = { kind: "checker", custom: "#58a1c6" };

/** The device widths the preview shows, in toolbar order; the first is the default. */
export const PREVIEW_DEVICES = ["desktop", "phone"] as const;
export type PreviewDevice = (typeof PREVIEW_DEVICES)[number];

/** Whether a backdrop reads as a light or a dark page (a custom colour by its luminance). */
export function backdropTone(backdrop: Backdrop): "light" | "dark" {
  if (backdrop.kind === "dark") return "dark";
  if (backdrop.kind !== "custom") return "light";
  const hex = /^#([0-9a-f]{6})$/i.exec(backdrop.custom)?.[1];
  if (hex === undefined) return "light";
  const [r, g, b] = [0, 2, 4].map((i) => Number.parseInt(hex.slice(i, i + 2), 16) / 255);
  // Rec. 709 luma: a page under the midpoint is a dark page.
  return 0.2126 * r + 0.7152 * g + 0.0722 * b < 0.5 ? "dark" : "light";
}

/**
 * Whether a backdrop does not suit a theme, for the host's ground: a light
 * widget on a dark page, or a dark one on a light page. `auto` follows the
 * visitor's system, so no one backdrop suits or fails it.
 */
export function backdropClashes(theme: EmbedTheme, backdrop: Backdrop): boolean {
  if (theme === "auto") return false;
  return (theme === "light") !== (backdropTone(backdrop) === "light");
}
