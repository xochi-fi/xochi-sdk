/**
 * A host's own seller pins never make a firm long-tail quote signable: the
 * shipped allowlist pins no seller on Base (8453), and a seller pinned for one
 * venue deployment is no authorization on another.
 */
import { afterEach, expect, it, vi } from "vitest";
import { TRUSTED_LONG_TAIL_SELLERS } from "../shared/longTailSellers.js";

const PROD = "https://riddler.axol.io";
const STAGING = "https://riddler-staging.axol.io";
// Only the staging deployment pins SOLVER; prod pins nobody. The shipped list
// (prod's Arbitrum seller only) is restored after each test.
const { stagingOnly } = vi.hoisted(() => ({ stagingOnly: { on: false } }));
vi.mock("../shared/longTailSellers.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../shared/longTailSellers.js")>();
  return {
    ...actual,
    get TRUSTED_LONG_TAIL_SELLERS() {
      return stagingOnly.on
        ? {
            riddler: {
              "https://riddler-staging.axol.io": {
                8453: [
                  {
                    seller: "0x0000000000000000000000000000000000005011",
                    valid_from: 0,
                    valid_until: Number.MAX_SAFE_INTEGER,
                  },
                ],
              },
            },
          }
        : actual.TRUSTED_LONG_TAIL_SELLERS;
    },
  };
});
import { CONFIG, SOLVER, ctx, firmLongTailQuote, Session } from "./test/session.js";

afterEach(() => {
  stagingOnly.on = false;
  vi.restoreAllMocks();
});

function quoteFirmLongTail(longTailDeployment: string | undefined) {
  const start = Math.floor(Date.now() / 1000);
  const expiry = start + 60;
  const pullDeadline = expiry + 60;
  vi.spyOn(Date, "now").mockReturnValue(start * 1000);
  const order = firmLongTailQuote({ expiry, pullDeadline });
  const session = new Session(
    ctx({
      expandedRoute: {
        quote: "firm",
        execute: true,
        longTail: true,
        newCorridor: true,
        fromAssetId: ctx().fromToken,
        toAssetId: ctx().toToken,
      },
    }),
    {
      ...CONFIG,
      ...(longTailDeployment ? { longTailDeployment } : {}),
      longTailSellers: {
        8453: [{ seller: SOLVER, valid_from: start - 60, valid_until: pullDeadline }],
      },
    },
    start * 1000,
  );
  session.quoteWith(order);
  return session.intent.status;
}

it("refuses a firm long-tail quote whose seller only the host pins", () => {
  for (const deployment of Object.values(TRUSTED_LONG_TAIL_SELLERS.riddler)) {
    expect(deployment[8453]).toBeUndefined();
  }
  for (const deployment of [PROD, STAGING, undefined]) {
    expect(quoteFirmLongTail(deployment)).not.toBe("quoted");
  }
});

it("a staging seller pin admits only on staging, never on prod or an unnamed deployment", () => {
  stagingOnly.on = true;
  expect(quoteFirmLongTail(STAGING)).toBe("quoted");
  expect(quoteFirmLongTail(PROD)).not.toBe("quoted");
  expect(quoteFirmLongTail(undefined)).not.toBe("quoted");
});
