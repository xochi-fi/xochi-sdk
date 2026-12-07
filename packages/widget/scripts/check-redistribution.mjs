import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

import { listFiles, unlistedAssets } from "./redistribution-lib.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const { assets } = JSON.parse(
  await readFile(new URL("../licenses/assets.json", import.meta.url), "utf8"),
);
async function matchesProjectException(asset) {
  if (asset.status !== "project-exception" || !asset.ownerDecision || !asset.sha256) return false;
  const bytes = await readFile(new URL(`../${asset.path}`, import.meta.url));
  return createHash("sha256").update(bytes).digest("hex") === asset.sha256;
}

const unlisted = unlistedAssets(await listFiles(`${root}src/assets`, root), assets);
if (unlisted.length > 0) {
  throw new Error(
    `Widget publication blocked: ${unlisted.join(", ")} ${
      unlisted.length === 1 ? "has" : "have"
    } no entry in licenses/assets.json. Record its source and permission there before shipping it.`,
  );
}

const unresolved = [];
for (const asset of assets) {
  if (asset.status !== "cleared" && !(await matchesProjectException(asset))) {
    unresolved.push(asset);
  }
}
if (unresolved.length > 0) {
  throw new Error(
    `Widget publication blocked: redistribution permission is unresolved for ${unresolved
      .map((asset) => asset.path)
      .join(
        ", ",
      )}. Obtain evidence and update licenses/assets.json; do not replace artwork or assume MIT.`,
  );
}
