/**
 * The host side of `trustFrame.browser.test.tsx`: the real
 * `createXochiWidget`, on the page for the test to call. Never shipped.
 */

import { createXochiWidget } from "@xochi/widget-lib";

declare global {
  interface Window {
    createXochiWidget: typeof createXochiWidget;
  }
}

window.createXochiWidget = createXochiWidget;
