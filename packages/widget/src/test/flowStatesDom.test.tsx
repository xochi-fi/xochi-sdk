// @vitest-environment jsdom

/** Every order screen but Buy's, in the Candidate D look (`flowStatesRecorder.ts`). */

import { vi } from "vitest";
import { getAddress } from "viem";
import { configureWidget } from "../config.js";
import { recordFlowStates } from "./flowStatesRecorder.js";
import { testBudget } from "./waitBudget.js";

/** The registry reads a chain; here an address is only an address. */
vi.mock("../lib/recipient/index.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../lib/recipient/index.js")>();
  return {
    ...original,
    resolveRecipient: async (input: string) => ({
      status: "resolved",
      recipient: { kind: "address", address: getAddress(input), input },
    }),
    readStealthRegistration: async () => ({ status: "not_published" }),
  };
});

vi.setConfig({ testTimeout: testBudget({ renders: 1, waits: 6 }) });
configureWidget({
  apiUrl: "https://api.xochi.fi",
  peerEnvironment: "staging",
  look: "candidate-d",
  solverPin: { erc3009Allowlist: [], permit2Allowlist: [], requirePin: false },
  depositAttestationSigner: "",
});
recordFlowStates("flow-states-dom", (name) => !name.startsWith("buy"));
