/**
 * Spacing for claim-all (item 416 stage 0, plan §3 "Unlinked claim-all").
 *
 * Claims sent back to back are linked by time even when each pays its own
 * destination. By default claim-all waits a random 30 s to 15 min between claims;
 * "Claim all now" is the explicit opt-in that skips the wait.
 *
 * The delay is drawn from `crypto.getRandomValues`, so the gaps carry no pattern an
 * observer could fit. Timers and randomness are injected for tests.
 */

export const CLAIM_SPACING_MIN_MS = 30_000;
export const CLAIM_SPACING_MAX_MS = 15 * 60_000;

/** Uniform in [0, 1), from the platform CSPRNG. */
export function secureRandom(): number {
  const word = new Uint32Array(1);
  crypto.getRandomValues(word);
  return word[0]! / 2 ** 32;
}

/** One gap, uniform in [{@link CLAIM_SPACING_MIN_MS}, {@link CLAIM_SPACING_MAX_MS}]. */
export function claimSpacingDelay(random: () => number = secureRandom): number {
  const r = Math.min(Math.max(random(), 0), 1);
  return Math.round(CLAIM_SPACING_MIN_MS + r * (CLAIM_SPACING_MAX_MS - CLAIM_SPACING_MIN_MS));
}

export interface SpacedRunDeps {
  /** Skip the gaps ("Claim all now"). */
  now: boolean;
  random?: () => number;
  /** Resolves after `ms`, or rejects/returns early when `signal` aborts. */
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  signal: AbortSignal;
  /** Called before each gap with its length and the claims still to send. */
  onWait?: (ms: number, remaining: number) => void;
}

/** What one claim told the runner. */
export type SpacedStep = "continue" | "stop";

export function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done, { once: true });
  });
}

/**
 * Run `claimOne` over `items` in order, one at a time, with a random gap BETWEEN
 * claims (none before the first, none after the last) unless `now`. Stops when the
 * signal aborts or a claim answers "stop". Returns how many claims ran.
 */
export async function runSpaced<T>(
  items: readonly T[],
  claimOne: (item: T) => Promise<SpacedStep>,
  deps: SpacedRunDeps,
): Promise<number> {
  const sleep = deps.sleep ?? abortableSleep;
  let ran = 0;
  for (const [index, item] of items.entries()) {
    if (deps.signal.aborted) break;
    if (index > 0 && !deps.now) {
      const ms = claimSpacingDelay(deps.random);
      deps.onWait?.(ms, items.length - index);
      await sleep(ms, deps.signal);
      if (deps.signal.aborted) break;
    }
    ran++;
    if ((await claimOne(item)) === "stop") break;
  }
  return ran;
}
