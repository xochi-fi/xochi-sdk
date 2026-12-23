// @vitest-environment jsdom

/**
 * Buy's order screens (`flowStatesRecorder.ts`). Alone, because the recorded
 * Peer offers are production's and the Candidate D look needs a staging build;
 * the look changes Buy's tokens, not its markup.
 */

import { vi } from "vitest";
import { recordFlowStates } from "./flowStatesRecorder.js";
import { testBudget } from "./waitBudget.js";

vi.setConfig({ testTimeout: testBudget({ renders: 1, waits: 6 }) });
recordFlowStates("flow-states-buy-dom", (name) => name.startsWith("buy"));
