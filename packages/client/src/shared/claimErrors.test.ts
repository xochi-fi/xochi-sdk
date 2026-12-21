import { describe, expect, it } from "vitest";
import { CLAIM_ERROR_CATEGORIES } from "./claimErrors.js";
import { StealthClaimPendingBodySchema } from "./claimPending.js";

describe("CLAIM_ERROR_CATEGORIES", () => {
  it("is closed, unique lowercase snake case, and names the pending body's category", () => {
    const options = CLAIM_ERROR_CATEGORIES.options;
    for (const category of options) expect(category).toMatch(/^[a-z][a-z_]*$/);
    expect(new Set(options).size).toBe(options.length);
    expect(options).toContain(StealthClaimPendingBodySchema.shape.error_category.value);
    expect(CLAIM_ERROR_CATEGORIES.safeParse("claim_something_else").success).toBe(false);
  });
});
