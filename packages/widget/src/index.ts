import { lazy } from "react";
import { requireWidgetConfiguration } from "./config.js";

export { applyInitialWidgetTheme } from "./frameStart.js";

export {
  configureWidget,
  readWidgetEmbedConfig,
  widgetLook,
  type WidgetEmbedConfig,
  type WidgetSettings,
} from "./config.js";

// Static imports would initialize wallet providers before deployment settings and browser shims.
/** Complete trading widget. Configure once and render inside React Suspense. */
export const Widget = lazy(async () => {
  requireWidgetConfiguration();
  await import("./browser.js");
  return import("./EmbedApp.js");
});
export * from "./ramp/peer/index.js";
