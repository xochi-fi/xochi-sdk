/**
 * Setup for the Candidate D run of the look-parameterised behaviour suites
 * (`vitest.config.ts`, project `candidate-d`): configures the widget as a
 * staging build in `look: "candidate-d"` before any suite renders, so the
 * same tests drive that look's markup (`test/look.ts`).
 */

import { configureWidget } from "../config.js";

configureWidget({
  apiUrl: "https://api.xochi.fi",
  peerEnvironment: "staging",
  look: "candidate-d",
  solverPin: { erc3009Allowlist: [], permit2Allowlist: [], requirePin: false },
  depositAttestationSigner: "",
});
