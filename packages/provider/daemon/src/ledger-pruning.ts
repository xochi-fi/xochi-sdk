/**
 * Expiry pruning for the credential-root replay ledger.
 *
 * `FileCredentialRootLedger.prune` deletes records whose `notAfter` has
 * passed; the daemon runs it at startup and then every
 * `LEDGER_PRUNE_INTERVAL_MS`, so the directory holds at most the windows still
 * open (bounded by request rate x `SIGNER_CREDENTIAL_ROOT_MAX_VALIDITY_SECONDS`).
 * Corrupt records are kept (they still refuse their digest) and reported.
 */

import type { FileCredentialRootLedger } from "@xochi/provider";
import { formatUnknownError } from "./error-format.ts";

export const LEDGER_PRUNE_INTERVAL_MS = 60 * 60 * 1000;

/** Run one prune pass and log what it did; a failure is logged, never thrown. */
export async function pruneLedgerOnce(
  ledger: FileCredentialRootLedger,
  log: (line: string) => void,
): Promise<void> {
  try {
    const { expired, orphans, corrupt } = await ledger.prune();
    if (expired + orphans > 0) {
      log(
        `[xochi-provider] credential-root ledger pruned ${String(expired)} expired record(s)` +
          ` and ${String(orphans)} orphaned temporary file(s)`,
      );
    }
    if (corrupt.length > 0) {
      log(
        `[xochi-provider] credential-root ledger has ${String(corrupt.length)} corrupt record(s)` +
          ` (see daemon README "Corrupt record"): ${corrupt.join(", ")}`,
      );
    }
  } catch (err) {
    log(`[xochi-provider] credential-root ledger prune failed: ${formatUnknownError(err)}`);
  }
}

/** Prune now, then on an interval that does not keep the process alive. Returns a stop function. */
export function scheduleLedgerPruning(
  ledger: FileCredentialRootLedger,
  log: (line: string) => void,
  intervalMs: number = LEDGER_PRUNE_INTERVAL_MS,
): { initial: Promise<void>; stop: () => void } {
  const initial = pruneLedgerOnce(ledger, log);
  const timer = setInterval(() => void pruneLedgerOnce(ledger, log), intervalMs);
  timer.unref();
  return { initial, stop: () => clearInterval(timer) };
}
