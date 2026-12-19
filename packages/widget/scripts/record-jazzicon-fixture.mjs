/**
 * Records src/test/fixtures/jazzicon-metamask.json: upstream
 * @metamask/jazzicon 2.0.0 (with the mersenne-twister 1.1.0 and color 0.11.4
 * it resolves) drawn in jsdom at diameter 100 for a few addresses, seeded as
 * MetaMask seeds an address. jazzicon.test.ts holds src/lib/jazzicon.ts to it.
 *
 * Upstream is not a dependency of this repo: install it outside the tree, then
 * point this script at that directory.
 *
 *   npm i --prefix /tmp/jazzicon-upstream --ignore-scripts @metamask/jazzicon@2.0.0 jsdom@26
 *   node scripts/record-jazzicon-fixture.mjs /tmp/jazzicon-upstream
 */
import { writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";

const root = process.argv[2];
if (!root)
  throw new Error("Usage: node scripts/record-jazzicon-fixture.mjs <upstream-install-dir>");
const require = createRequire(join(resolve(root), "package.json"));

const { version } = require("@metamask/jazzicon/package.json");
if (version !== "2.0.0") throw new Error(`Expected @metamask/jazzicon 2.0.0, found ${version}`);
const { JSDOM } = require("jsdom");
globalThis.document = new JSDOM("").window.document;
const jazzicon = require("@metamask/jazzicon");

const ADDRESSES = [
  "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045",
  "0x1111111111111111111111111111111111111111",
  "0xF1C3a1b2c3d4e5f60718293a4b5c6d7e8f90096d",
  "0x0000000000000000000000000000000000000000",
  "0xbBBCe157ecBB945b1F92Af88413b911910C727c8",
  "0xFFfFfFffFFfffFFfFFfFFFFFffFFFffffFfFFFfF",
  "0x1091aBcDeF0123456789aBcDeF0123456789B4c8",
  "0x9D51D507BC7264d4fE8Ad1cf7Fe191933A0a81d6",
];

const recorded = ADDRESSES.map((address) => {
  const paper = jazzicon(100, Number.parseInt(address.slice(2, 10), 16));
  const shapes = [...paper.querySelectorAll("rect")].map((rect) => ({
    transform: rect.getAttribute("transform"),
    fill: rect.getAttribute("fill"),
  }));
  return { address, background: paper.style.background, shapes };
});

const out = new URL("../src/test/fixtures/jazzicon-metamask.json", import.meta.url);
await writeFile(out, `${JSON.stringify(recorded, null, 2)}\n`);
console.log(`Wrote ${recorded.length} upstream jazzicons to ${out.pathname}`);
