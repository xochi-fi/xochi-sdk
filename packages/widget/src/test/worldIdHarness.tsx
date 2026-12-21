/**
 * Browser harness for the World ID connect row (`WorldIdConnect.browser.test.tsx`):
 * the real hook and row, the real request code against the test's fake World
 * ID issuer over HTTP, and an IDKit double (`IdkitDouble`) that implements
 * IDKit's launcher contract with statuses the test sets. Bundled with esbuild
 * and served by the fake issuer; never shipped (`src/test` is not built).
 *
 * The picker's flow is stood in for by `prove`: it runs the credential source
 * with a local test wallet and reports the outcome as `useCredentialProof`
 * does for an own source (the proof and confirm step are its own suites').
 */

import { useState } from "react";
import { createRoot } from "react-dom/client";
import { bytesToHex, hexToBytes, keccak256, numberToBytes, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";

import { CredentialIssuerRefusedError } from "../credential/flow.js";
import { ProviderBadge } from "../credential/ProviderBadge.js";
import { parseCredentialProofSettings } from "../credential/settings.js";
import type { CredentialSource, ProveOutcome } from "../credential/useCredentialProof.js";
import { useWorldIdConnect, WorldIdRow } from "../credential/WorldIdConnect.js";
import type { IdkitLaunch, IdkitLauncher, IdkitPoll } from "../credential/worldIdKit.js";

interface HarnessConfig {
  settings: unknown;
  keys: readonly Hex[];
  width: number;
}

type IdkitScript = IdkitPoll["type"] | "confirmed_dummy" | { failed: string };

interface Harness {
  /** IDKit double: what the next poll answers. */
  idkit: (next: IdkitScript) => void;
  /** Every launch the row made, as IDKit received it. */
  launches: IdkitLaunch[];
  /** Polls answered so far. */
  polls: () => number;
  /** Switch the connected wallet. */
  wallet: (index: number) => void;
  /** Outcomes of the picker's flow, in order. */
  outcomes: ProveOutcome[];
  /** The picker's flow is busy (`skipped`, as `useCredentialProof` answers mid-run). */
  busy: boolean;
  /** Switch to this wallet as World answers `confirmed` (before the flow signs). */
  switchOnConfirm: number | null;
  /** Messages the wallets signed. */
  signatures: () => number;
}

declare global {
  interface Window {
    harnessConfig: HarnessConfig;
    harness: Harness;
  }
}

const config = window.harnessConfig;
const settings = parseCredentialProofSettings(config.settings, { staging: true });
function required<T>(value: T | null | undefined, what: string): T {
  if (value === null || value === undefined) throw new Error(`harness: no ${what}`);
  return value;
}
const world = required(settings.worldId, "worldId in the settings");
const provider = required(
  settings.signers.find((entry) => entry.id === world.providerId),
  "World ID provider",
);
const accounts = config.keys.map((key) => privateKeyToAccount(key));

/** World ID's signal hash for a wallet: `keccak256(address bytes) >> 8`. */
function signalHash(holder: Address): Hex {
  return bytesToHex(numberToBytes(BigInt(keccak256(hexToBytes(holder))) >> 8n, { size: 32 }));
}

let script: IdkitScript = "waiting_for_connection";
let polls = 0;
const launches: IdkitLaunch[] = [];
const outcomes: ProveOutcome[] = [];

/** IDKit's contract with scripted statuses; a confirmed result is an Orb proof for the launch. */
const idkitDouble: IdkitLauncher = async (launch) => {
  launches.push(launch);
  script = "waiting_for_connection";
  return {
    connectorURI: `https://world.org/verify?t=wld&i=${launch.rpContext.nonce.slice(2, 18)}`,
    poll: async (signal) => {
      if (signal.aborted) throw signal.reason;
      polls += 1;
      if (typeof script === "object") return { type: "failed", error: script.failed };
      if (script === "confirmed_dummy") return { type: "confirmed", result: {} };
      if (script !== "confirmed") return { type: script };
      if (window.harness.switchOnConfirm !== null)
        window.harness.wallet(window.harness.switchOnConfirm);
      return {
        type: "confirmed",
        result: {
          protocol_version: "3.0",
          nonce: launch.rpContext.nonce,
          action: launch.action,
          environment: launch.environment,
          responses: [
            {
              identifier: "orb",
              signal_hash: signalHash(launch.holder),
              proof: `0x${"12".repeat(256)}`,
              merkle_root: `0x${"34".repeat(32)}`,
              nullifier: `0x${"56".repeat(32)}`,
            },
          ],
        },
      };
    },
  };
};

function Harness() {
  const [index, setIndex] = useState(0);
  const account = accounts[index];
  if (account === undefined) throw new Error("harness: no such wallet");
  const prove = async (source: CredentialSource): Promise<ProveOutcome> => {
    if (window.harness.busy) {
      outcomes.push({ kind: "skipped" });
      return { kind: "skipped" };
    }
    let outcome: ProveOutcome;
    // The flow switches chain and reads chain time before it asks: a moment.
    await new Promise((done) => setTimeout(done, 50));
    try {
      await source.request({
        holder: account.address,
        now: Math.floor(Date.now() / 1000),
        sign: (typed) => {
          signatures += 1;
          return account.signTypedData(typed);
        },
      });
      outcome = { kind: "sent" };
    } catch (error) {
      outcome =
        error instanceof CredentialIssuerRefusedError
          ? { kind: "refused", refusal: error.refusal, retryAtMs: error.retryAtMs }
          : { kind: "failed", stage: "credential", message: String(error) };
    }
    outcomes.push(outcome);
    return outcome;
  };
  const connect = useWorldIdConnect({
    world,
    deployment: settings.deployment,
    holder: account.address,
    prove,
    launch: idkitDouble,
    pollMs: 40,
  });
  window.harness.wallet = setIndex;
  return (
    <div className="trust-picker trust-picker--inline" style={{ width: config.width }}>
      <div className="credential-proof trust-picker__panel" data-style="candidate-d">
        <button type="button" className="trust-back" aria-label="Back">
          {"<"}
        </button>
        <section className="trust-connect" aria-label="Connect a provider">
          <h3 className="trust-label">Connect a provider</h3>
          <WorldIdRow
            connect={connect}
            world={world}
            provider={provider}
            badge={<ProviderBadge provider={provider} size="list" />}
            busy={false}
            network="Base Sepolia"
          />
          <p className="trust-soon">More providers soon: Humanity Protocol, Self</p>
        </section>
      </div>
    </div>
  );
}

let signatures = 0;

window.harness = {
  busy: false,
  switchOnConfirm: null,
  signatures: () => signatures,
  idkit: (next) => {
    script = next;
  },
  launches,
  polls: () => polls,
  wallet: () => undefined,
  outcomes,
};

const root = document.getElementById("root");
if (root === null) throw new Error("harness: no #root");
createRoot(root).render(<Harness />);
