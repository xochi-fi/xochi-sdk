/** First-swap guide progress and its single per-wallet persistence flag. */

export const FIRST_RUN_GUIDE_PREFIX = "xochi.guide.v1:";
const HIDDEN = "hidden";

export interface FirstRunGuideInput {
  connected: boolean;
  proven: boolean;
  swapped: boolean;
  received: boolean;
}

export type FirstRunGuideStepId = "connect" | "prove" | "swap" | "receive";

export interface FirstRunGuideStep {
  id: FirstRunGuideStepId;
  done: boolean;
}

/** Progress is always derived; none of it is written to storage. */
export function guideSteps(input: FirstRunGuideInput): {
  done: number;
  next: FirstRunGuideStepId | null;
  steps: readonly FirstRunGuideStep[];
} {
  const steps: readonly FirstRunGuideStep[] = [
    { id: "connect", done: input.connected },
    { id: "prove", done: input.proven },
    { id: "swap", done: input.swapped },
    { id: "receive", done: input.received },
  ];
  return {
    done: steps.filter((step) => step.done).length,
    next: steps.find((step) => !step.done)?.id ?? null,
    steps,
  };
}

const key = (address: string): string => `${FIRST_RUN_GUIDE_PREFIX}${address.toLowerCase()}`;

function storage(): Storage | undefined {
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
}

/**
 * Whether the guide is hidden for this wallet. Disconnected state has no
 * storage scope: the guide starts only once the wallet gives it one.
 */
export function guideHidden(address: string | undefined): boolean {
  if (address === undefined) return false;
  const store = storage();
  if (store === undefined) return false;
  try {
    return store.getItem(key(address)) === HIDDEN;
  } catch {
    return false;
  }
}

/** Hide after dismissal or completion. Storage failure leaves the guide usable. */
export function hideGuide(address: string | undefined): boolean {
  if (address === undefined) return false;
  const store = storage();
  if (store === undefined) return false;
  try {
    store.setItem(key(address), HIDDEN);
    return true;
  } catch {
    return false;
  }
}
