/**
 * The frame side of `embedFrame.browser.test.tsx`: what a frame's entry runs
 * on `/embed`, as xochi-widget's lazily loaded EmbedApp chunk runs it. The
 * shipped `applyInitialWidgetTheme` first, then the host bridge (the real
 * `connectToHost`, which EmbedApp's provider stack starts), then a ready mark
 * for the test. `window.chunkDelay` (ms) stands in for the chunk arriving
 * after the frame's stylesheet has painted. Bundled with Vite and served by
 * the test; never shipped (`src/test` is not built).
 */

import { connectToHost } from "@xochi/widget-lib";
import { applyInitialWidgetTheme } from "../frameStart.js";

declare global {
  interface Window {
    chunkDelay?: number;
  }
}

function start(): void {
  applyInitialWidgetTheme(window.location.search);
  connectToHost();
  document.documentElement.dataset.ready = "";
}

const delay = window.chunkDelay ?? 0;
if (delay > 0) window.setTimeout(start, delay);
else start();
