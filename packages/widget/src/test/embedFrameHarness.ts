/**
 * The frame side of `embedFrame.browser.test.tsx`: what a frame's entry runs
 * on `/embed` before its trading chunk (xochi-widget's EmbedApp), the shipped
 * `applyInitialWidgetTheme`, then a ready mark for the test. Bundled with Vite
 * and served by the test; never shipped (`src/test` is not built).
 */

import { applyInitialWidgetTheme } from "../frameStart.js";

applyInitialWidgetTheme(window.location.search);
document.documentElement.dataset.ready = "";
