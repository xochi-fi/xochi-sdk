/**
 * Records src/test/fixtures/name-avatars.json: the Ethereum mainnet JSON-RPC
 * calls and token-metadata fetches resolveNameAvatar makes for a few public
 * names, so avatar.test.ts replays real answers without the network.
 *
 *   npx tsx scripts/record-avatar-fixtures.ts [rpc-url]
 *
 * Rerun when a recorded name changes its avatar; the test names what it
 * expects from each case.
 */
import { writeFile } from "node:fs/promises";
import { createPublicClient, custom, http, type Address, type PublicClient } from "viem";
import { mainnet } from "viem/chains";

import { resolveNameAvatar, type FetchJson } from "../src/lib/recipient/avatar.js";
import type { PrimaryName } from "../src/lib/recipient/index.js";

const rpcUrl = process.argv[2] ?? "https://ethereum-rpc.publicnode.com";
const upstream = createPublicClient({ chain: mainnet, transport: http(rpcUrl) });

const CASES: readonly { name: PrimaryName; owner: Address }[] = [
  {
    name: { name: "vitalik.eth", service: "ENS" },
    owner: "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045",
  },
  {
    name: { name: "luc.eth", service: "ENS" },
    owner: "0x225f137127d9067788314bc7fcc1f36746a3c3B5",
  },
  {
    name: { name: "matoken.eth", service: "ENS" },
    owner: "0x5A384227B65FA093DEC03Ec34e111Db80A040615",
  },
  {
    name: { name: "gns.gwei", service: "GNS" },
    owner: "0xbBBCe157ecBB945b1F92Af88413b911910C727c8",
  },
  {
    name: { name: "eth.wei", service: "WNS" },
    owner: "0xD24C9bd55ed078806894104Df1D95E955C7419ae",
  },
];

const rpc: Record<string, unknown> = {};
const metadata: Record<string, unknown> = {};

const recording = createPublicClient({
  chain: mainnet,
  transport: custom(
    {
      async request({ method, params }) {
        const result = await upstream.request({ method, params } as never);
        if (method === "eth_call") {
          const [{ to, data }] = params as [{ to: string; data: string }];
          rpc[`${to.toLowerCase()}:${data}`] = result;
        }
        return result;
      },
    },
    { retryCount: 0 },
  ),
}) as PublicClient;

const fetchJson: FetchJson = async (url, signal) => {
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error(`${response.status} from ${url}`);
  const body: unknown = await response.json();
  metadata[url] = body;
  return body;
};

const results: Record<string, readonly string[]> = {};
for (const { name, owner } of CASES) {
  results[name.name] = await resolveNameAvatar(
    name,
    owner,
    { mainnetClient: recording, clientFor: () => undefined, fetchJson },
    undefined,
  );
}

const out = new URL("../src/test/fixtures/name-avatars.json", import.meta.url);
await writeFile(
  out,
  `${JSON.stringify({ recordedAt: new Date().toISOString().slice(0, 10), results, rpc, metadata }, null, 2)}\n`,
);
console.log(results);
