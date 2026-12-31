import "../browser.js";
import { createRoot } from "react-dom/client";
import { configureWidget } from "../config.js";
import EmbedApp from "../EmbedApp.js";
import { applyInitialWidgetTheme } from "../frameStart.js";

configureWidget({
  apiUrl: location.origin,
  depositAttestationSigner: "",
  firstPartyHosts: new URL(document.referrer).origin,
  embedPresentations: ["candidate-d"],
});
applyInitialWidgetTheme(location.search);
createRoot(document.getElementById("root")!).render(<EmbedApp />);
