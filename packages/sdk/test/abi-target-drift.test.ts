/**
 * The XIP-1 target ABIs (`SETTLEMENT_REGISTRY_TARGET_ABI`, `ORACLE_TARGET_ABI`,
 * `VERIFIER_TARGET_ABI`) and constants vs ERC-8262 main's forge artifacts and
 * sources (78eab2c: #73 b988755 + #76), entry by entry.
 *
 * - Every target entry exists on main with the same signature.
 * - Every entry main added over the pinned ERC-8262 commit (CI's
 *   `ERC_8262_REF`), and every main custom error, is in the target ABI or,
 *   unchanged, in the pinned SDK ABI (`SETTLEMENT_REGISTRY_ABI`, `ORACLE_ABI`,
 *   `VERIFIER_ABI`). The registry ABIs carry all of main's registry.
 * - The pinned SDK entries main lacks are exactly the ones the target replaces
 *   or removed, named below; a new difference fails.
 * - `MAX_SUB_TRADES`, `TRADE_TTL_SECONDS`, `MAX_TRADE_LIFETIME_SECONDS` and
 *   `UNPROVABLE_CAUSE` match the registry source.
 *
 * Reads the target checkout (ERC_8262_TARGET_PATH, else `ERC-8262-target`
 * beside the repo; CI's `erc8262` action with `target: true`) and the pinned
 * one (ERC_8262_PATH, else `ERC-8262`) after `forge build`; skipped otherwise
 * locally, fails under CI unless `ERC_8262_TARGET_CHECKED` says another job
 * of the same run already passed it (release.yml's `sdk-target`, so the
 * publish job builds only the pinned commit).
 */

import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { ORACLE_ABI, ORACLE_TARGET_ABI, VERIFIER_ABI, VERIFIER_TARGET_ABI } from "../src/abis.js";
import {
  MAX_TRADE_LIFETIME_SECONDS,
  SETTLEMENT_REGISTRY_ABI,
  SETTLEMENT_REGISTRY_TARGET_ABI,
  TRADE_TTL_SECONDS,
  UNPROVABLE_CAUSE,
} from "../src/settlement-registry.js";
import { MAX_SUB_TRADES } from "../src/split.js";
import { signatures, type AbiItem } from "./abi-signatures.js";

const TEST_DIR = new URL(".", import.meta.url).pathname;
const ERC_8262 =
  process.env.ERC_8262_TARGET_PATH ?? resolve(TEST_DIR, "../../../../ERC-8262-target");
const OUT = resolve(ERC_8262, "out");
const PINNED_OUT = resolve(
  process.env.ERC_8262_PATH ?? resolve(TEST_DIR, "../../../../ERC-8262"),
  "out",
);

const CONTRACTS: Array<{
  name: string;
  artifact: string;
  pinned: readonly AbiItem[];
  target: readonly AbiItem[];
  /** Pinned signatures main no longer has, each replaced or removed by the target. */
  superseded: string[];
  /** The SDK ABI carries the whole contract, not a subset. */
  complete: boolean;
}> = [
  {
    name: "SettlementRegistry",
    artifact: "SettlementRegistry.sol/SettlementRegistry.json",
    pinned: SETTLEMENT_REGISTRY_ABI,
    target: SETTLEMENT_REGISTRY_TARGET_ABI,
    superseded: [
      // Returns the derived trade id on main (same selector).
      "function registerTrade(bytes32,uint8,uint8) returns () nonpayable",
      // Twelve fields on main; the nine-field prefix still decodes.
      "function getSettlement(bytes32) returns ((bytes32,address,uint8,uint8,uint8,uint256,uint256,bool,bool)) view",
      // Replaced by PatternProofPredatesLastLeg.
      "error PatternProofPredatesTrade(bytes32,uint256,uint256)",
    ],
    complete: true,
  },
  {
    name: "ERC8262Oracle",
    artifact: "ERC8262Oracle.sol/ERC8262Oracle.json",
    pinned: ORACLE_ABI,
    target: ORACLE_TARGET_ABI,
    // Per-jurisdiction on main: registerReportingThreshold(uint8,bytes32).
    superseded: ["function registerReportingThreshold(bytes32) returns () nonpayable"],
    complete: false,
  },
  {
    name: "ERC8262Verifier",
    artifact: "ERC8262Verifier.sol/ERC8262Verifier.json",
    pinned: VERIFIER_ABI,
    target: VERIFIER_TARGET_ABI,
    superseded: [],
    complete: false,
  },
];

function artifactSignatures(out: string, artifact: string, only?: string): Set<string> {
  const path = resolve(out, artifact);
  expect(existsSync(path), `missing ${path} -- run forge build there`).toBe(true);
  return signatures((JSON.parse(readFileSync(path, "utf-8")) as { abi: AbiItem[] }).abi, only);
}

const available = existsSync(OUT) && existsSync(PINNED_OUT);

const required = !!process.env.CI && !process.env.ERC_8262_TARGET_CHECKED;

describe.skipIf(!required && !available)("target ABIs vs ERC-8262 main", () => {
  describe.each(CONTRACTS)("$name", ({ artifact, pinned, target, superseded, complete }) => {
    const main = (only?: string) => artifactSignatures(OUT, artifact, only);
    const sdk = (only?: string) =>
      new Set([...signatures(target, only), ...signatures(pinned, only)]);

    it("every target entry exists on main with the same signature", () => {
      const onMain = main();
      expect([...signatures(target)].filter((s) => !onMain.has(s))).toEqual([]);
    });

    it("every entry main added over the pinned commit is in the target or pinned ABI", () => {
      const before = artifactSignatures(PINNED_OUT, artifact);
      const known = sdk();
      expect([...main()].filter((s) => !before.has(s) && !known.has(s))).toEqual([]);
    });

    it("every main custom error is decodable", () => {
      const known = sdk("error");
      expect([...main("error")].filter((s) => !known.has(s))).toEqual([]);
    });

    it.runIf(complete)("every main entry is in the target or pinned ABI", () => {
      const known = sdk();
      expect([...main()].filter((s) => !known.has(s))).toEqual([]);
    });

    it("the pinned entries main lacks are exactly the superseded ones", () => {
      const onMain = main();
      expect([...signatures(pinned)].filter((s) => !onMain.has(s)).sort()).toEqual(
        [...superseded].sort(),
      );
    });
  });

  describe("SettlementRegistry constants", () => {
    const source = () => readFileSync(resolve(ERC_8262, "src/SettlementRegistry.sol"), "utf8");
    const constant = (name: string): string => {
      const match = new RegExp(`\\b${name} = ([^;]+);`).exec(source());
      expect(match, `${name} missing from SettlementRegistry.sol`).not.toBeNull();
      return (match as RegExpExecArray)[1].trim();
    };

    it("MAX_SUB_TRADES", () => {
      expect(constant("MAX_SUB_TRADES")).toBe(String(MAX_SUB_TRADES));
    });

    it("TRADE_TTL and MAX_TRADE_LIFETIME", () => {
      expect(constant("TRADE_TTL")).toBe(`${String(TRADE_TTL_SECONDS / 86_400)} days`);
      expect(constant("MAX_TRADE_LIFETIME")).toBe(
        `${String(MAX_TRADE_LIFETIME_SECONDS / 86_400)} days`,
      );
    });

    it("UNPROVABLE_CAUSE", () => {
      expect(Number(constant("CAUSE_REVOKED_LEG"))).toBe(UNPROVABLE_CAUSE.REVOKED_LEG);
      expect(Number(constant("CAUSE_THRESHOLD_REVOKED"))).toBe(UNPROVABLE_CAUSE.THRESHOLD_REVOKED);
      expect(Number(constant("CAUSE_PATTERN_REFUSED"))).toBe(UNPROVABLE_CAUSE.PATTERN_REFUSED);
    });
  });
});
