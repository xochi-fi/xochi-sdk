/** Pinned Noir compiler version. Circuit JSONs from ERC-8262 must match. */
export const EXPECTED_NOIR_VERSION = "1.0.0";

import type { CompiledCircuit } from "./types.js";

// The exact release, optionally followed by `+<commit>` build metadata. A prefix
// match would let a pre-release such as `1.0.0-beta.20+<hash>` through.
const COMPATIBLE_NOIR_VERSION = new RegExp(
  `^${EXPECTED_NOIR_VERSION.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(\\+|$)`,
);

/** True when `version` is EXPECTED_NOIR_VERSION, with or without `+<commit>` build metadata. */
export function isCompatibleNoirVersion(version: string | undefined): boolean {
  return typeof version === "string" && COMPATIBLE_NOIR_VERSION.test(version);
}

/** Throws unless the artifact records a compatible `noir_version`; a missing one is refused. */
export function assertCompatibleNoirVersion(circuit: CompiledCircuit): void {
  if (!isCompatibleNoirVersion(circuit.noir_version)) {
    throw new Error(
      `Circuit compiled with ${circuit.noir_version ?? "an unrecorded Noir version"}, expected ${EXPECTED_NOIR_VERSION}`,
    );
  }
}
