/**
 * The host side of `embedFrame.browser.test.tsx`: the real
 * `createXochiWidget`, on the page for the test to call. Never shipped.
 */

import { createXochiWidget, type XochiWidget } from "@xochi/widget-lib";

declare global {
  interface Window {
    createXochiWidget: typeof createXochiWidget;
    widget?: XochiWidget;
  }
}

window.createXochiWidget = createXochiWidget;
