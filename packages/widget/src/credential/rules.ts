/**
 * The rules (jurisdiction) a proof is filed under, as the Trust picker,
 * receipt and row tooltip name them: a short code that always shows, a
 * region mark where one is vendored (`assets/flags/`, `flags.ts`), and the
 * full name for the tooltip and the accessible name. The mark never stands
 * alone: the code sits beside it, so the choice never depends on knowing a
 * flag.
 *
 * The parenthesised regime is the one ERC-8262's `JurisdictionConfig` names
 * for each slot's thresholds.
 */

import { jurisdictionLabel } from "./disclosure.js";

/** The vendored marks (`assets/flags/`, UK and UAE from `assets/countries/`): every rules set has one. */
export type RulesFlag = "eu" | "us" | "sg" | "gb" | "ae";

const RULES: Readonly<Record<number, { name: string; flag: RulesFlag | null }>> = {
  0: { name: "EU rules (MiCA)", flag: "eu" },
  1: { name: "US rules (BSA)", flag: "us" },
  2: { name: "UK rules (MLR)", flag: "gb" },
  3: { name: "Singapore rules (MAS)", flag: "sg" },
  4: { name: "UAE rules (VARA)", flag: "ae" },
};

export interface Rules {
  /** `EU`, `US`: always shown. */
  code: string;
  /** `EU rules (MiCA)`: the tooltip and the accessible name. */
  name: string;
  flag: RulesFlag | null;
}

export function rulesOf(jurisdictionId: number): Rules {
  const code = jurisdictionLabel(jurisdictionId);
  const entry = RULES[jurisdictionId];
  return { code, name: entry?.name ?? `${code} rules`, flag: entry?.flag ?? null };
}
