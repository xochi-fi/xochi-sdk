import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import {
  appendFileSync,
  cpSync,
  existsSync,
  globSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { assertPeerLock, PEER_SDK_VERSION } from "./verify-peer-graph.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
assert(
  args.length === 0 || (args.length === 1 && args[0] === "--published-dependencies"),
  "Usage: node scripts/verify-widget-consumer.mjs [--published-dependencies]",
);
const publishedDependencies = args.includes("--published-dependencies");
const releaseTarball = publishedDependencies && process.env.WIDGET_RELEASE_TARBALL;
// npm derives gitHead for a directory publish only. Include the checked-out
// commit before packing so the consumer tests the exact release bytes.
const releaseHead = releaseTarball
  ? execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim()
  : null;
const mode = publishedDependencies ? "published-dependencies" : "local-artifact-rehearsal";
const registry = "https://registry.npmjs.org/";
const json = (path) => JSON.parse(readFileSync(path, "utf8"));
const widgetManifest = json(join(root, "packages/widget/package.json"));
const exactVersion = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const prerequisites = Object.entries(widgetManifest.dependencies).filter(([name]) =>
  name.startsWith("@xochi/"),
);
assert(
  typeof widgetManifest.version === "string" && exactVersion.test(widgetManifest.version),
  "Assign the widget release candidate version before verification",
);
assert(!widgetManifest.xochiRehearsalOnly, "Use the real source package metadata");
if (publishedDependencies) {
  for (const name of ["@xochi/client", "@xochi/signer", "@xochi/widget-lib"]) {
    assert(
      prerequisites.some(([dependency]) => dependency === name),
      `Missing prerequisite ${name}`,
    );
  }
  for (const [name, version] of prerequisites) {
    assert(
      typeof version === "string" && exactVersion.test(version),
      `${name}: release verification requires an exact, already published prerequisite version`,
    );
  }
}
const publicCache = execFileSync("npm", ["config", "get", "cache"], {
  cwd: root,
  encoding: "utf8",
}).trim();
const rehearsal = mkdtempSync(join(tmpdir(), "xochi-widget-consumer-"));
console.log("Consumer verification mode:", mode);
console.log("Isolated verification directory:", rehearsal);
const artifacts = join(rehearsal, "artifacts");
const consumer = join(rehearsal, "consumer");
const home = join(rehearsal, "home");
for (const directory of [artifacts, consumer, home]) mkdirSync(directory, { recursive: true });
const npmrc = join(home, ".npmrc");
const globalrc = join(home, "global.npmrc");
writeFileSync(npmrc, "registry=https://registry.npmjs.org/\n");
writeFileSync(globalrc, "");
const env = { ...process.env };
for (const key of Object.keys(env)) {
  if (/token|secret|password|credential/i.test(key) || /^npm_config_/i.test(key)) delete env[key];
}
Object.assign(env, {
  NODE_ENV: "production",
  HOME: home,
  NPM_CONFIG_CACHE: publicCache,
  NPM_CONFIG_USERCONFIG: npmrc,
  NPM_CONFIG_GLOBALCONFIG: globalrc,
  NPM_CONFIG_REGISTRY: "https://registry.npmjs.org/",
});
const run = (command, args, cwd = consumer) =>
  execFileSync(command, args, {
    cwd,
    env,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
    maxBuffer: 32 * 1024 * 1024,
  });
const publishedPrerequisites = publishedDependencies
  ? prerequisites.map(([name, version]) => {
      const metadata = JSON.parse(
        run("npm", [
          "view",
          `${name}@${version}`,
          "--json",
          "--prefer-online",
          "--registry",
          registry,
        ]),
      );
      assert(
        metadata.name === name && metadata.version === version,
        `${name}: registry version mismatch`,
      );
      assert(
        metadata.dist?.tarball?.startsWith(registry) && metadata.dist.integrity,
        `${name}@${version}: public registry tarball and integrity are required`,
      );
      return { name, version, tarball: metadata.dist.tarball, integrity: metadata.dist.integrity };
    })
  : [];
const exportTargets = (value) =>
  typeof value === "string"
    ? [value]
    : value && typeof value === "object"
      ? Object.values(value).flatMap(exportTargets)
      : [];
const assertExports = (manifest, directory, included) => {
  for (const target of exportTargets(manifest.exports)) {
    const matches = globSync(target, { cwd: directory }).filter((path) =>
      statSync(join(directory, path)).isFile(),
    );
    assert(matches.length, `${manifest.name}: missing export target ${target}`);
    for (const path of matches) {
      assert(included.has(path.replace(/^\.\//, "")), `${manifest.name}: unpacked export ${path}`);
    }
  }
};
const records = [];
const tarballs = [];
for (const name of publishedDependencies
  ? ["widget"]
  : ["signer", "client", "widget-lib", "sdk", "widget"]) {
  const source = join(root, "packages", name);
  const stage = join(rehearsal, `stage-${name}`);
  mkdirSync(stage);
  const manifest = json(join(source, "package.json"));
  const sourceVersion = manifest.version ?? null;
  const required = new Set([
    ...manifest.files,
    "LICENSE",
    "README.md",
    ...(name === "widget"
      ? [
          "THIRD_PARTY_NOTICES.txt",
          "licenses",
          "licenses/assets.json",
          "licenses/Monaspace-OFL-1.1.txt",
          "licenses/rainbowkit-MIT.txt",
          "licenses/xochi-shared-MIT.txt",
        ]
      : []),
  ]);
  for (const pattern of required) {
    const matches = globSync(pattern, { cwd: source });
    assert(matches.length, `${name}: missing required package content ${pattern}`);
    for (const item of matches) {
      mkdirSync(dirname(join(stage, item)), { recursive: true });
      cpSync(join(source, item), join(stage, item), { recursive: true });
    }
  }
  assert(existsSync(join(stage, "dist")), `${name}: build before packing`);
  if (releaseTarball) {
    assert.equal(releaseHead, process.env.GITHUB_SHA, "wrong release checkout");
    // A tarball publish would silently skip any new directory-only hooks.
    for (const hook of ["prepack", "prepare", "postpack", "publish", "postpublish"]) {
      assert(!manifest.scripts?.[hook], `Handle widget ${hook} before publishing a tarball`);
    }
    writeFileSync(
      join(stage, "package.json"),
      JSON.stringify({ ...manifest, gitHead: releaseHead }, null, 2) + "\n",
    );
  } else {
    writeFileSync(join(stage, "package.json"), JSON.stringify(manifest, null, 2));
  }
  const packed = JSON.parse(
    run("npm", ["pack", "--ignore-scripts", "--json", "--pack-destination", artifacts], stage),
  )[0];
  const included = new Set(packed.files.map(({ path }) => path));
  for (const path of globSync("**/*", { cwd: stage })) {
    if (statSync(join(stage, path)).isFile()) {
      assert(included.has(path), `${name}: package omitted required file ${path}`);
    }
  }
  assertExports(manifest, stage, included);
  if (name === "widget") {
    for (const subpath of [
      ".",
      "./configurator",
      "./configurator-model",
      "./integration",
      "./styles.css",
      "./assets/*",
      "./package.json",
    ]) {
      assert(manifest.exports[subpath], `missing widget export ${subpath}`);
    }
    for (const pattern of ["dist/types/**/*.d.ts", "dist/*.css", "dist/assets/*"]) {
      assert(globSync(pattern, { cwd: stage }).length, `widget: missing ${pattern}`);
    }
  }
  const tarball = join(artifacts, packed.filename);
  tarballs.push(tarball);
  records.push({
    name: manifest.name,
    sourceVersion,
    packedVersion: manifest.version,
    provenance: "local source artifact",
    rehearsalOnly: !publishedDependencies,
    sha512: createHash("sha512").update(readFileSync(tarball)).digest("hex"),
    file: tarball,
  });
}
writeFileSync(
  join(consumer, "package.json"),
  JSON.stringify(
    {
      name: "widget-packed-consumer",
      private: true,
      type: "module",
      overrides: {
        "@walletconnect/core": "^2.26.0",
        "@walletconnect/ethereum-provider": "^2.26.0",
        "@walletconnect/sign-client": "^2.26.0",
        "@walletconnect/universal-provider": "^2.26.0",
        "@walletconnect/utils": "^2.26.0",
        cuer: "0.0.4",
      },
    },
    null,
    2,
  ),
);
console.log(
  run("npm", [
    "install",
    "--ignore-scripts",
    "--no-audit",
    "--no-fund",
    ...tarballs,
    "react@^19.2.4",
    "react-dom@^19.2.4",
    "vite@^6.0.0",
    "typescript@^6.0.3",
    "@types/react@^19.2.14",
    "@types/react-dom@^19.2.3",
    "@types/node@^26.4.1",
  ]),
);
const installedLock = json(join(consumer, "package-lock.json"));
for (const prerequisite of publishedPrerequisites) {
  const installed = installedLock.packages[`node_modules/${prerequisite.name}`];
  assert(installed, `${prerequisite.name}: missing from installed consumer`);
  assert.equal(
    installed.version,
    prerequisite.version,
    `${prerequisite.name}: installed version mismatch`,
  );
  assert.equal(
    installed.resolved,
    prerequisite.tarball,
    `${prerequisite.name}: non-registry resolution`,
  );
  assert.equal(
    installed.integrity,
    prerequisite.integrity,
    `${prerequisite.name}: registry integrity mismatch`,
  );
}
const localArtifacts = new Map(records.map((record) => [`node_modules/${record.name}`, record]));
for (const [path, entry] of Object.entries(installedLock.packages)) {
  if (!path) continue;
  assert(!entry.link, `${path}: consumer must not use links`);
  const local = localArtifacts.get(path);
  if (local) {
    assert.equal(entry.version, local.packedVersion, `${path}: wrong installed version`);
    assert.equal(resolve(consumer, entry.resolved.replace(/^file:/, "")), local.file);
    assert.equal(entry.integrity, `sha512-${Buffer.from(local.sha512, "hex").toString("base64")}`);
  } else {
    assert(entry.resolved?.startsWith(registry), `${path}: public registry resolution required`);
  }
}
for (const path of localArtifacts.keys()) {
  assert(installedLock.packages[path], `${path}: local tarball was not installed`);
}
assertPeerLock(installedLock);
console.log(`PASS: one public Peer SDK (${PEER_SDK_VERSION}); no @zkp2p/cash`);
const peerCheck = spawnSync("npm", ["ls", "react", "react-dom", "--json"], {
  cwd: consumer,
  env,
  encoding: "utf8",
  maxBuffer: 16 * 1024 * 1024,
});
if (peerCheck.error)
  throw new Error("React peer validation could not start", { cause: peerCheck.error });
assert(
  peerCheck.status === 0 || peerCheck.status === 1,
  `React peer validation failed unexpectedly: ${peerCheck.stderr}`,
);
const peerGraph = JSON.parse(peerCheck.stdout);
const reactPeerValidation = {
  valid: peerCheck.status === 0 && (peerGraph.problems ?? []).length === 0,
  react: peerGraph.dependencies?.react?.version,
  reactDom: peerGraph.dependencies?.["react-dom"]?.version,
  problems: peerGraph.problems ?? [],
};
const failures = [];
if (reactPeerValidation.valid) {
  console.log(
    `PASS: React peer closure (React ${reactPeerValidation.react}, React DOM ${reactPeerValidation.reactDom}, zero problems)`,
  );
} else {
  const failure = `React peer closure: ${reactPeerValidation.problems.join("; ") || peerCheck.stderr}`;
  console.error(`FAIL: ${failure}`);
  failures.push(failure);
}
const verify = (label, command, args) => {
  try {
    console.log(run(command, args));
    console.log(`PASS: ${label}`);
    return "passed";
  } catch (error) {
    console.error(`FAIL: ${label}`, error.stdout || error.message);
    failures.push(label);
    return "failed";
  }
};
// Resolve from the packed widget's RainbowKit, including any nested install.
// Cuer 0.0.3 requests a zero border and current qr rejects it while rendering.
verify("RainbowKit desktop QR", "node", [
  "--input-type=module",
  "-e",
  `import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
const widget = createRequire(import.meta.resolve('@xochi/widget/package.json'));
const rainbow = createRequire(widget.resolve('@rainbow-me/rainbowkit'));
assert.equal(rainbow('cuer/package.json').version, '0.0.4');
const { Cuer } = await import(pathToFileURL(rainbow.resolve('cuer')).href);
const qr = createElement(Cuer.Root, { value: 'offline', errorCorrection: 'medium' }, createElement(Cuer.Cells));
assert.match(renderToStaticMarkup(qr), /<svg/);`,
]);
console.log(
  run("node", [
    "--input-type=module",
    "-e",
    `import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { atomic, parseRamp, rampOutcome } from '@xochi/client';
const cjs = createRequire(import.meta.url)('@xochi/client');
const schema = JSON.parse(readFileSync(new URL(import.meta.resolve('@xochi/client/ramp/contract.schema.json')), 'utf8'));
const fixtures = JSON.parse(readFileSync(new URL(import.meta.resolve('@xochi/client/ramp/conformance.json')), 'utf8'));
assert.equal(schema.$id, 'https://xochi.fi/contracts/ramp/1');
assert.equal(atomic(90071992547409931234567890n), '90071992547409931234567890');
assert.equal(cjs.atomic(90071992547409931234567890n), '90071992547409931234567890');
for (const row of fixtures.wire_cases) {
  const parsed = parseRamp(row.input);
  assert.equal(parsed.ok, row.valid, row.id);
  assert.deepEqual(cjs.parseRamp(row.input), parsed, row.id);
  if (parsed.ok && parsed.value.kind === 'snapshot' && row.expected_outcome) {
    assert.equal(rampOutcome(parsed.value).state, row.expected_outcome, row.id);
  }
}
for (const row of fixtures.atomic_cases) {
  if (row.valid) assert.equal(atomic(row.value), row.value);
  else assert.throws(() => atomic(row.value));
}
console.log(JSON.stringify({ contract_version: fixtures.contract_version, wire_vectors: fixtures.wire_cases.length, atomic_vectors: fixtures.atomic_cases.length, formats: ['esm', 'cjs'] }));`,
  ]),
);
const installedRoot = join(consumer, "node_modules/@xochi/widget");
const peerTypeReferences = globSync("dist/**/*.d.{ts,mts,cts}", { cwd: installedRoot }).filter(
  (path) => readFileSync(join(installedRoot, path), "utf8").includes("@zkp2p/sdk"),
);
if (peerTypeReferences.length) {
  const failure = `Packed widget declarations reference @zkp2p/sdk: ${peerTypeReferences.join(", ")}`;
  console.error(`FAIL: ${failure}`);
  failures.push(failure);
} else {
  console.log("PASS: packed widget declarations have no @zkp2p/sdk references");
}
const installed = json(join(installedRoot, "package.json"));
if (releaseTarball) assert.equal(installed.gitHead, releaseHead, "wrong release commit");
assertExports(installed, installedRoot, new Set(globSync("**/*", { cwd: installedRoot })));
const asset = globSync("dist/assets/*", { cwd: installedRoot }).find((path) =>
  statSync(join(installedRoot, path)).isFile(),
);
assert(asset, "installed widget has no assets");
assert(
  installed.peerDependencies.react && installed.peerDependencies["react-dom"],
  "React must be a peer",
);
assert(
  Array.isArray(installed.sideEffects) &&
    installed.sideEffects.some((path) => path.includes("css")),
  "CSS must remain side-effectful",
);
writeFileSync(
  join(consumer, "tsconfig.json"),
  JSON.stringify(
    {
      compilerOptions: {
        target: "ES2022",
        module: "ESNext",
        moduleResolution: "Bundler",
        jsx: "react-jsx",
        strict: true,
        noEmit: true,
        skipLibCheck: false,
        types: ["node"],
      },
      include: ["*.tsx"],
    },
    null,
    2,
  ),
);
writeFileSync(
  join(consumer, "index.html"),
  '<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><div id="root"></div><script type="module" src="/main.tsx"></script></body></html>',
);
writeFileSync(
  join(consumer, "main.tsx"),
  `import { StrictMode, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { Widget, configureWidget } from '@xochi/widget';
import { Configurator } from '@xochi/widget/configurator';
import * as model from '@xochi/widget/configurator-model';
import widgetAsset from '@xochi/widget/assets/${basename(asset)}';
import { atomic, parseRamp, type AtomicAmount } from '@xochi/client';
import '@xochi/widget/styles.css';
configureWidget({ apiUrl: 'http://localhost:8788', development: true,
  solverPin: { erc3009Allowlist: [], permit2Allowlist: [], requirePin: true }, depositAttestationSigner: '' });
void model;
const exact: AtomicAmount = atomic('90071992547409931234567890');
void exact;
void parseRamp({ contract_version: 'ramp/1', kind: 'error', code: 'capabilities_unavailable' });
void import('@xochi/widget/integration');
document.documentElement.dataset.widgetAsset = widgetAsset;
createRoot(document.getElementById('root')!).render(<StrictMode><Suspense fallback={null}>
{location.pathname === '/embed' ? <Widget /> : <Configurator />}
</Suspense></StrictMode>);
`,
);
const declarations = verify("Strict TypeScript declarations", "npx", ["--no-install", "tsc"]);
const consumerBuild = verify("Widget production build", "npx", ["--no-install", "vite", "build"]);
// World ID's IDKit is an optional peer, imported only by `@xochi/widget/world-id`:
// a consumer that does not install it builds, and its output carries none of it.
if (existsSync(join(consumer, "node_modules/@worldcoin/idkit-core"))) {
  failures.push("Consumer installed @worldcoin/idkit-core: it must stay an optional peer");
  console.error("FAIL: consumer installed @worldcoin/idkit-core");
}
const idkitChunks = globSync("dist/**/*.js", { cwd: consumer }).filter((path) =>
  /idkit-core|IDKit\.request|bridge\.worldcoin\.org/.test(
    readFileSync(join(consumer, path), "utf8"),
  ),
);
if (idkitChunks.length) {
  const failure = `Consumer build carries IDKit: ${idkitChunks.join(", ")}`;
  console.error(`FAIL: ${failure}`);
  failures.push(failure);
} else {
  console.log("PASS: consumer build without @worldcoin/idkit-core carries no IDKit chunk");
}
writeFileSync(
  join(consumer, "configurator-only.html"),
  '<!doctype html><html><body><div id="root"></div><script type="module" src="/configurator-only.tsx"></script></body></html>',
);
writeFileSync(
  join(consumer, "configurator-only.tsx"),
  `import { Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { Configurator, configureWidget } from '@xochi/widget/configurator';
import '@xochi/widget/styles.css';
configureWidget({ apiUrl: 'http://localhost:8788', solverPin: { erc3009Allowlist: [], permit2Allowlist: [], requirePin: true }, depositAttestationSigner: '' });
createRoot(document.getElementById('root')!).render(<Suspense fallback={null}><Configurator /></Suspense>);
`,
);
writeFileSync(
  join(consumer, "configurator.config.mjs"),
  `import { defineConfig } from 'vite';
export default defineConfig({
  build: { outDir: 'dist-configurator', rollupOptions: { input: 'configurator-only.html' } },
  plugins: [{ name: 'wallet-free-configurator', generateBundle(_options, bundle) {
    const modules = Object.values(bundle).flatMap(item => item.type === 'chunk' ? Object.keys(item.modules) : []);
    const forbidden = modules.filter(id => ['wagmi', '@wagmi', '@rainbow-me', '@walletconnect', '@coinbase', '@reown'].some(name => id.includes('/node_modules/' + name + '/')));
    if (forbidden.length) throw new Error('Configurator bundled wallet code: ' + forbidden.join(', '));
  } }],
});
`,
);
const configuratorBuild = verify("Wallet-free configurator production build", "npx", [
  "--no-install",
  "vite",
  "build",
  "--config",
  "configurator.config.mjs",
]);
const result = {
  mode,
  state: failures.length
    ? "CONSUMER VERIFICATION FAILED"
    : publishedDependencies
      ? "LOCAL WIDGET ARTIFACT VERIFIED AGAINST PUBLISHED DEPENDENCIES — NOT PUBLISHED OR DEPLOYED"
      : "LOCAL-ARTIFACT REHEARSAL ONLY — NOT RELEASE QUALIFICATION",
  widgetSourceVersion: widgetManifest.version ?? null,
  prerequisiteProvenance: publishedDependencies
    ? "public npm registry"
    : "local workspace tarballs",
  publishedPrerequisites,
  workspaceOverridesApplied: false,
  reactPeerValidation,
  artifacts: records,
  consumer,
  credentialFreeInstall: true,
  privateRegistryDependency: false,
  peerSdkVersion: PEER_SDK_VERSION,
  declarations,
  peerTypeReferences,
  consumerBuild,
  configuratorBuild,
  failures,
};
writeFileSync(join(rehearsal, "verification.json"), JSON.stringify(result, null, 2));
console.log(JSON.stringify(result, null, 2));
assert.equal(failures.length, 0, failures.join("\n"));

// Release only the bytes installed and checked above. Local rehearsals also
// pack workspace dependencies and can never supply the release artifact.
if (releaseTarball) {
  const [widget] = records;
  assert.equal(widget.name, "@xochi/widget");
  const bytes = readFileSync(widget.file);
  assert.equal(createHash("sha512").update(bytes).digest("hex"), widget.sha512);
  writeFileSync(releaseTarball, bytes, { flag: "wx" });
  appendFileSync(process.env.GITHUB_OUTPUT, `sha512=${widget.sha512}\n`);
}
