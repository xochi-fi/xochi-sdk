// `pretest`: the widget's tests import its workspace dependencies through
// their built `dist/` (package exports), so a fresh clone has nothing to
// resolve. Build any that is missing, in CI's order (signer first: the
// others read its `.d.ts`); with every `dist/` present this does nothing.
// Each entry is the file vitest resolves: the package's ESM `import` export,
// not its CommonJS build (a dual build can have one without the other).
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const DEPS = [
  ["@xochi/signer", "packages/signer/dist/index.js"],
  ["@xochi/client", "packages/client/dist/esm/index.js"],
  ["@xochi/widget-lib", "packages/widget-lib/dist/esm/index.js"],
  ["@xochi/sdk", "packages/sdk/dist/index.js"],
  ["@xochi/provider", "packages/provider/dist/index.js"],
];

const missing = DEPS.filter(([, entry]) => !existsSync(`${root}${entry}`));
for (const [name] of missing) {
  console.log(`[widget pretest] ${name} has no dist/: building it`);
  execFileSync("npm", ["run", "build", "-w", name], { cwd: root, stdio: "inherit" });
}
