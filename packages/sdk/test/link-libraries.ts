/**
 * Deploys the external libraries a forge artifact links and returns its
 * creation code with each library's address spliced in at the offsets forge
 * records in `bytecode.linkReferences`.
 *
 * ERC-8262's generated verifiers link more than one library (bb 6.0.0:
 * `RelationsLib` and `ZKTranscriptLib`), so every placeholder is resolved by
 * name rather than all of them to one address.
 */

import { existsSync, readFileSync } from "node:fs";
import { basename, resolve } from "node:path";

import type { Address, Hex } from "viem";

type LinkReferences = Record<string, Record<string, { start: number; length: number }[]>>;

interface ForgeArtifact {
  bytecode: { object: Hex; linkReferences?: LinkReferences };
}

function loadArtifact(erc8262: string, source: string, contract: string): ForgeArtifact {
  const path = resolve(erc8262, `out/${source}/${contract}.json`);
  if (!existsSync(path)) {
    throw new Error(`forge artifact missing at ${path} -- run \`forge build\` in ERC-8262 first`);
  }
  return JSON.parse(readFileSync(path, "utf-8")) as ForgeArtifact;
}

export async function linkedBytecode(
  erc8262: string,
  source: string,
  contract: string,
  deploy: (bytecode: Hex) => Promise<Address>,
): Promise<Hex> {
  const { bytecode } = loadArtifact(erc8262, source, contract);
  let raw = bytecode.object.slice(2);
  for (const [libPath, libs] of Object.entries(bytecode.linkReferences ?? {})) {
    for (const [libName, refs] of Object.entries(libs)) {
      const lib = loadArtifact(erc8262, basename(libPath), libName);
      const address = (await deploy(lib.bytecode.object)).slice(2).toLowerCase();
      for (const { start, length } of refs) {
        if (length !== 20) throw new Error(`${libName}: link reference of ${String(length)} bytes`);
        raw = raw.slice(0, start * 2) + address + raw.slice((start + length) * 2);
      }
    }
  }
  if (raw.includes("__$")) {
    throw new Error(`${contract}: unresolved library links remain in bytecode`);
  }
  return `0x${raw}`;
}
