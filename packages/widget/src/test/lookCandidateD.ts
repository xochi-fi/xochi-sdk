/**
 * Setup for the Candidate D run of the look-parameterised behaviour suites
 * (`vitest.config.ts`, project `candidate-d`): configures the widget as a
 * staging build in `look: "candidate-d"` before any suite renders, so the
 * same tests drive that look's markup (`test/look.ts`).
 *
 * It also holds the run to its claim: a suite listed in `LOOK_SUITES` must
 * render the look's markup (an element with a `cd-` class, or `data-look` on
 * <html>) at least once, or it is only a classic rerun. A suite whose
 * components do not follow the look is listed in `RERUN_ONLY` with its reason.
 */

import { afterAll } from "vitest";
import { configureWidget } from "../config.js";

configureWidget({
  apiUrl: "https://api.xochi.fi",
  peerEnvironment: "staging",
  look: "candidate-d",
  solverPin: { erc3009Allowlist: [], permit2Allowlist: [], requirePin: false },
  depositAttestationSigner: "",
});

/**
 * Listed suites that render no Candidate D markup, each with its reason. They
 * run here because the look must not change their behaviour, but their
 * components keep one markup in both looks.
 */
const RERUN_ONLY: Record<string, string> = {
  "signRefusal.test.tsx": "SwapFlowModal: one markup; the look restyles it by CSS only",
  "flowDisclosure.test.tsx": "SwapFlowModal and IntentView: one markup, restyled by CSS only",
  "executionProof.test.tsx": "SwapFlowModal, SwapResult and SolverRace: one markup, CSS only",
  "flowCapture.test.tsx":
    "SwapFlowModal and the flow state: one markup, CSS only; ActivityFeed's route differs, but this suite asserts no route",
  "pairGating.test.tsx": "classic's TokenSearchModal, rendered on its own (classic only)",
};

const lookMarkup = (node: Node): boolean =>
  node instanceof Element &&
  (/(^|\s)cd-/.test(node.getAttribute("class") ?? "") ||
    node.querySelector('[class*="cd-"]') !== null);

let rendered = false;
if (typeof document !== "undefined") {
  const seen = (): void => {
    rendered = true;
    observer.disconnect();
  };
  const observer = new MutationObserver((records) => {
    for (const record of records) {
      if (record.type === "attributes" && document.documentElement.dataset.look === "candidate-d")
        return seen();
      for (const node of Array.from(record.addedNodes)) if (lookMarkup(node)) return seen();
      if (record.type === "attributes" && lookMarkup(record.target)) return seen();
    }
  });
  observer.observe(document, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ["class", "data-look"],
  });
}

// Vitest hands the suite as the second argument (the first is the fixture
// context, which must be destructured).
afterAll(({}, suite: { name?: string; file?: { filepath?: string } }) => {
  const file = suite.file?.filepath ?? suite.name ?? "a LOOK_SUITES file";
  const exempt = Object.keys(RERUN_ONLY).some((name) => file.endsWith(name));
  if (!rendered && !exempt)
    throw new Error(
      `${file} is in LOOK_SUITES but rendered no Candidate D markup (a cd- class or data-look): ` +
        "list it in RERUN_ONLY in src/test/lookCandidateD.ts with its reason, or drop it from LOOK_SUITES.",
    );
});
