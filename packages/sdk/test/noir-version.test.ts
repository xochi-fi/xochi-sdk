import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, describe, expect, it } from "vitest";

import { BundledCircuitLoader, NodeCircuitLoader } from "../src/circuits.js";
import {
  EXPECTED_NOIR_VERSION,
  assertCompatibleNoirVersion,
  isCompatibleNoirVersion,
} from "../src/noir-version.js";
import type { CompiledCircuit } from "../src/types.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const BUNDLED = resolve(HERE, "../circuits/compliance.json");

/** The bundled compliance artifact with its `noir_version` replaced (or removed). */
function artifactWith(version: string | undefined): CompiledCircuit {
  const circuit = JSON.parse(readFileSync(BUNDLED, "utf-8")) as CompiledCircuit;
  if (version === undefined) {
    delete circuit.noir_version;
  } else {
    circuit.noir_version = version;
  }
  return circuit;
}

const scratch: string[] = [];
afterAll(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

/** A scratch ERC-8262 layout holding one `circuits/target/compliance.json`. */
function repoWith(circuit: CompiledCircuit): string {
  const root = mkdtempSync(join(tmpdir(), "noir-version-"));
  scratch.push(root);
  mkdirSync(join(root, "circuits/target"), { recursive: true });
  writeFileSync(join(root, "circuits/target/compliance.json"), JSON.stringify(circuit));
  return root;
}

describe("noir_version pin", () => {
  it.each([
    EXPECTED_NOIR_VERSION,
    `${EXPECTED_NOIR_VERSION}+275d3ab1a5c916c6ea73e8d6b943f685f574500c`,
  ])("accepts %s", (version) => {
    expect(isCompatibleNoirVersion(version)).toBe(true);
    expect(() => assertCompatibleNoirVersion(artifactWith(version))).not.toThrow();
  });

  it.each([
    "1.0.0-beta.20+b4236c1957d0c26cb65d82adc9e5447b6ff1d629",
    "1.0.0-beta.20",
    "1.0.01",
    "1.0.0.1",
    "1.0.1",
    "",
  ])("refuses %s", (version) => {
    expect(isCompatibleNoirVersion(version)).toBe(false);
    expect(() => assertCompatibleNoirVersion(artifactWith(version))).toThrow(
      `expected ${EXPECTED_NOIR_VERSION}`,
    );
  });

  it("refuses an artifact that records no noir_version", () => {
    expect(isCompatibleNoirVersion(undefined)).toBe(false);
    expect(() => assertCompatibleNoirVersion(artifactWith(undefined))).toThrow(
      "unrecorded Noir version",
    );
  });

  it("NodeCircuitLoader refuses a beta.20 artifact", async () => {
    const root = repoWith(artifactWith("1.0.0-beta.20+b4236c1957d0c26cb65d82adc9e5447b6ff1d629"));
    await expect(new NodeCircuitLoader(root).load("compliance")).rejects.toThrow(
      "Circuit compiled with 1.0.0-beta.20+b4236c1957d0c26cb65d82adc9e5447b6ff1d629",
    );
  });

  it("BundledCircuitLoader refuses a beta.20 artifact", async () => {
    const root = repoWith(artifactWith("1.0.0-beta.20"));
    await expect(
      new BundledCircuitLoader(join(root, "circuits/target")).load("compliance"),
    ).rejects.toThrow("Circuit compiled with 1.0.0-beta.20");
  });
});
