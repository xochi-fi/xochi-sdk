import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

import { hashMismatches, listFiles, unlistedAssets } from "./redistribution-lib.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const { assets } = JSON.parse(
  await readFile(new URL("../licenses/assets.json", import.meta.url), "utf8"),
);
const files = await listFiles(`${root}src`, root);

const unlisted = unlistedAssets(files, assets);
if (unlisted.length > 0) {
  throw new Error(
    `Widget publication blocked: ${unlisted.join(", ")} ${
      unlisted.length === 1 ? "has" : "have"
    } no entry in licenses/assets.json. Record its source, permission and sha256 there before shipping it.`,
  );
}

const hashOf = (file) =>
  createHash("sha256")
    .update(readFileSync(`${root}${file}`))
    .digest("hex");
const mismatched = hashMismatches(files, assets, hashOf);
if (mismatched.length > 0) {
  throw new Error(
    `Widget publication blocked: licenses/assets.json does not clear these bytes: ${mismatched.join(
      ", ",
    )}. A replaced file needs its entry reviewed and its sha256 updated.`,
  );
}

const unresolved = assets.filter(
  (asset) =>
    asset.status !== "cleared" && !(asset.status === "project-exception" && asset.ownerDecision),
);
if (unresolved.length > 0) {
  throw new Error(
    `Widget publication blocked: redistribution permission is unresolved for ${unresolved
      .map((asset) => asset.path)
      .join(
        ", ",
      )}. Obtain evidence and update licenses/assets.json; do not replace artwork or assume MIT.`,
  );
}
