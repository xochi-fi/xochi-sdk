// Release guard: a workspace package publishes only when every `@xochi/*`
// dependency it names is already released with the source its tests ran on.
//
//   node scripts/verify-released-prerequisites.mjs <@xochi/name>
//
// Why. In this monorepo a dependent's tests resolve `@xochi/*` through
// workspace links, so they run against main's source, while a consumer of
// the published package installs the registry version the manifest names.
// When those differ the release ships behaviour no test saw. Item 404: widget
// 0.10.0 pinned `@xochi/client` 0.6.0, but client 0.6.0 was tagged (#415)
// before the receive-amount wiring (#413) merged, so the published widget
// read `exactOutput` from a client that never set it and kept Receive
// read-only on every route.
//
// Rule. For each `@xochi/*` entry in `dependencies` and `peerDependencies`,
// the version it names (an exact pin, or the floor of a `^`/`~` range) must
// have a `<dir>-v<version>` tag, and the shipped source under
// `packages/<dir>/src` (tests and fixtures excluded) must be unchanged between
// that tag and HEAD. Otherwise release the dependency first and move
// the pin or floor to it (`.github/workflows/release.yml` header, "First
// publish": changed dependencies publish before consumers pin them).
//
// Run by `release.yml` for workspace packages only: `@xochi/recipient-core`
// installs its dependencies from the registry through its own lockfile, so its
// tests already run on what it pins. Not a CI check: main is ahead of the last
// release between releases, by design. Needs the release tags (a full clone).

import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const [name, ...rest] = process.argv.slice(2);
if (!name?.startsWith("@xochi/") || rest.length > 0) {
  console.error("Usage: node scripts/verify-released-prerequisites.mjs <@xochi/name>");
  process.exit(2);
}

const dirOf = (pkg) => pkg.slice("@xochi/".length);
const manifestPath = join(root, "packages", dirOf(name), "package.json");
if (!existsSync(manifestPath)) {
  console.error(`${name}: no packages/${dirOf(name)}/package.json`);
  process.exit(2);
}
const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
if (manifest.name !== name) {
  console.error(`packages/${dirOf(name)}/package.json is ${manifest.name}, not ${name}`);
  process.exit(2);
}

// Shipped source only: a test or fixture under src/ never reaches the registry.
const shipped = (dir) => [
  `packages/${dir}/src`,
  `:(exclude,glob)packages/${dir}/src/**/*.test.*`,
  `:(exclude,glob)packages/${dir}/src/**/test/**`,
];
const git = (...args) => spawnSync("git", args, { cwd: root, encoding: "utf8" });
const floor = /^[\^~]?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/;
const failures = [];
let checked = 0;

for (const field of ["dependencies", "peerDependencies"]) {
  for (const [dep, range] of Object.entries(manifest[field] ?? {})) {
    if (!dep.startsWith("@xochi/")) continue;
    checked += 1;
    const match = floor.exec(range);
    if (!match) {
      failures.push(`${dep} "${range}": name an exact version or a ^/~ floor`);
      continue;
    }
    const version = match[1];
    const dir = dirOf(dep);
    const tag = `${dir}-v${version}`;
    if (git("rev-parse", "-q", "--verify", `refs/tags/${tag}`).status !== 0) {
      failures.push(`${dep} ${range}: tag ${tag} does not exist; release ${dep}@${version} first`);
      continue;
    }
    const diff = git("diff", "--quiet", tag, "HEAD", "--", ...shipped(dir));
    if (diff.status === 1) {
      const files = execFileSync(
        "git",
        ["diff", "--name-only", tag, "HEAD", "--", ...shipped(dir)],
        { cwd: root, encoding: "utf8" },
      ).trim();
      failures.push(
        `${dep} ${range}: packages/${dir}/src changed since ${tag}, so ${name}'s tests ran on ` +
          `source the registry's ${dep}@${version} does not carry. Release ${dep} and move the ` +
          `pin. Changed:\n    ${files.split("\n").join("\n    ")}`,
      );
    } else if (diff.status !== 0) {
      failures.push(`${dep}: git diff against ${tag} failed: ${diff.stderr.trim()}`);
    }
  }
}

if (failures.length > 0) {
  console.error(`${name}@${manifest.version}: unreleased prerequisites; refusing to publish`);
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}
console.log(`${name}@${manifest.version}: ${checked} @xochi prerequisite(s) released as tested`);
