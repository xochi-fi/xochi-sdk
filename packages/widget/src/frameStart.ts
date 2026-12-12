/**
 * What a frame's entry script runs on `/embed` before the trading chunk loads
 * (xochi-widget's EmbedApp). No heavy imports: it must stay cheap to load.
 */

import { parseEmbedParams } from "@xochi/widget-lib";
import { EMBED_THEME_APP } from "./pages/trade/embedTheme.js";
import { applyTheme } from "./hooks/applyTheme.js";
import { markEmbeddedFrame } from "./lib/embedFrame.js";

/**
 * Apply a fixed frame theme, and the host's ground (`ground=host`), before the
 * frame's trading chunk loads and so before it sends the ready handshake. The
 * stylesheet may already have painted once; `createXochiWidget` keeps a
 * host-ground iframe invisible until that handshake, so the host never sees
 * that paint. Does not affect configurator pages.
 */
export function applyInitialWidgetTheme(search: string): void {
  const fixed = EMBED_THEME_APP[parseEmbedParams(search).theme ?? "auto"];
  if (fixed !== null) applyTheme(fixed);
  markEmbeddedFrame(search);
}
