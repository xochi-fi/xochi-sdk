/**
 * Regenerate `test/fixtures/credential-tree-vector.json` from ERC-8262's
 * `scripts/credential-tree.ts` (checkout beside the repo, or ERC_8262_PATH).
 * The vector's input is fixed here; its output is only ever ERC-8262's.
 *
 *   npm run generate:tree-vector -w @xochi/issuer
 */

import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ERC_8262, runErc8262CredentialTree } from "../test/erc8262.ts";

const ISSUANCE = {
  providerId: 1,
  credentials: [
    {
      submitter: "0x000000000000000000000000000000000000dEaD",
      credentialType: 1,
      credentialAttribute: "1",
      expiryTimestamp: 1_800_000_000,
    },
    {
      submitter: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
      credentialType: 4,
      credentialAttribute:
        "21888242871839275222246405745257275088548364400416034343698204186575808495616",
      expiryTimestamp: 1_796_600_000,
    },
    {
      submitter: "0x14dC79964da2C08b23698B3D3cc7Ca32193d9955",
      credentialType: 1,
      credentialAttribute: "0",
      expiryTimestamp: 1_799_999_999,
    },
  ],
};
const EPOCH = 1_796_500_000n;

const directory = mkdtempSync(join(tmpdir(), "issuer-vector-"));
try {
  const issuanceFile = join(directory, "issuance.json");
  writeFileSync(issuanceFile, JSON.stringify(ISSUANCE));
  const tree = await runErc8262CredentialTree(issuanceFile, EPOCH);
  const commit = execFileSync("git", ["-C", ERC_8262, "rev-parse", "HEAD"], {
    encoding: "utf8",
  }).trim();
  const vector = {
    source: `ERC-8262 scripts/credential-tree.ts at ${commit}`,
    issuance: ISSUANCE,
    epoch: EPOCH.toString(),
    tree,
  };
  writeFileSync(
    new URL("../test/fixtures/credential-tree-vector.json", import.meta.url),
    `${JSON.stringify(vector, null, 2)}\n`,
  );
  process.stdout.write(`root ${tree.root} from ${commit}\n`);
} finally {
  rmSync(directory, { recursive: true, force: true });
}
