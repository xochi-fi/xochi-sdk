// @vitest-environment jsdom
/**
 * World ID with the picker's real flow: `useCredentialProof` and
 * `useWorldIdConnect` together in the Trust picker, on a wagmi config whose
 * wallet is wagmi's in-memory `mock` connector (it signs through `eth_sign`
 * and `eth_signTypedData_v4` on the chain's RPC, refusing typed data for
 * another chain than its active one, as MetaMask does), against a local JSON-RPC node and two local issuers
 * (the deploy's and World ID's), all real HTTP servers. IDKit is a double
 * that implements the launcher contract. No module is mocked.
 *
 * - The picker's Prove waits while a World ID session runs, and the
 *   session's approval goes through the real flow (chain switch, chain time,
 *   the wallet's signature, the World ID issuer).
 * - A wallet switch after World approves never signs nor posts the proof.
 * - A refusal from one issuer never locks proving from the other.
 */

import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { useState, type ReactNode } from "react";
import { getAddress, numberToHex, type Address, type Chain, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { baseSepolia, sepolia } from "viem/chains";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createConfig, createConnector, http, useAccount, WagmiProvider, type Config } from "wagmi";
import { connect, getAccount, signTypedData } from "wagmi/actions";
import { mock } from "wagmi/connectors";

import DEPLOYMENT from "../../../sdk/test/fixtures/erc8262-deployment-84532.anvil.json";
import { configureWidget } from "../config.js";
import { requestWorldIdCredential } from "./flow.js";
import {
  credentialRefusalBody,
  credentialRequestTypedData,
  walletSignalHash,
  type CredentialRefusalCode,
} from "./request.js";
import { parseCredentialProofSettings, type CredentialProofConfig } from "./settings.js";
import { TrustPicker, TrustRow } from "./TrustRow.js";
import { useCredentialProof, type CredentialProofState } from "./useCredentialProof.js";
import {
  useWorldIdConnect,
  worldIdRenewalSource,
  type WorldIdConnectState,
} from "./WorldIdConnect.js";
import type { IdkitLauncher, IdkitPoll } from "./worldIdKit.js";
import { HOST_WALLET_ID } from "../wagmi.js";

// Anvil's first two dev keys: test wallets only.
const ALICE = privateKeyToAccount(
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
);
const BOB = privateKeyToAccount(
  "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a7412f4603b6b78690d",
);
const WALLETS = [ALICE, BOB];
const ACTION = "xochi-personhood-84532";
const APP_ID = "app_staging_flow";
const RP_ID = "rp_a561e2d5635bc8a5";
const NOW_S = 1_800_000_000;

interface Local {
  url: string;
  /** JSON-RPC methods (node) or paths (issuers) asked, in order. */
  seen: string[];
  close: () => Promise<void>;
}

async function listen(
  handle: (path: string, body: unknown, res: ServerResponse) => Promise<void>,
): Promise<Local> {
  const seen: string[] = [];
  const server: Server = createServer((req: IncomingMessage, res) => {
    void (async () => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      const text = Buffer.concat(chunks).toString("utf8");
      const body = text === "" ? null : (JSON.parse(text) as unknown);
      const path = new URL(req.url ?? "/", "http://local").pathname;
      seen.push(path === "/" && body !== null ? (body as { method: string }).method : path);
      await handle(path, body, res);
    })().catch((error: unknown) => {
      console.error("[local server]", error);
      res.writeHead(500).end();
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const port = (server.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${String(port)}/`,
    seen,
    close: () => new Promise<void>((done) => server.close(() => done())),
  };
}

const json = (res: ServerResponse, status: number, body: unknown, headers = {}) => {
  res.writeHead(status, { "content-type": "application/json", ...headers });
  res.end(JSON.stringify(body));
};

const refuse = (res: ServerResponse, status: number, code: CredentialRefusalCode, retry?: number) =>
  json(
    res,
    status,
    credentialRefusalBody(code, code.toLowerCase(), retry),
    retry === undefined ? {} : { "retry-after": String(retry) },
  );

/** A chain node in miniature: a fixed block, an Oracle with no attestation, wallets that sign. */
const nodeDelayMs = { block: 0 };
/** The node is down: every read answers HTTP 502. */
const nodeDown = { on: false };
/** Run once by the next block read (the flow's chain-time read after World approves). */
const nextBlockRead: { run: (() => void) | null } = { run: null };
async function startNode(): Promise<Local> {
  const block = {
    number: "0x10",
    hash: `0x${"11".repeat(32)}`,
    parentHash: `0x${"22".repeat(32)}`,
    timestamp: numberToHex(NOW_S),
    nonce: "0x0000000000000000",
    difficulty: "0x0",
    totalDifficulty: "0x0",
    gasLimit: "0x1c9c380",
    gasUsed: "0x0",
    miner: "0x0000000000000000000000000000000000000000",
    extraData: "0x",
    logsBloom: `0x${"00".repeat(256)}`,
    sha3Uncles: `0x${"33".repeat(32)}`,
    stateRoot: `0x${"44".repeat(32)}`,
    receiptsRoot: `0x${"55".repeat(32)}`,
    transactionsRoot: `0x${"66".repeat(32)}`,
    mixHash: `0x${"00".repeat(32)}`,
    baseFeePerGas: "0x1",
    size: "0x200",
    transactions: [],
    uncles: [],
  };
  return listen(async (_path, body, res) => {
    const { id, method, params } = body as { id: number; method: string; params: unknown[] };
    if (nodeDown.on) {
      res.writeHead(502).end();
      return;
    }
    const answer = (result: unknown) => json(res, 200, { jsonrpc: "2.0", id, result });
    switch (method) {
      case "eth_chainId":
        return answer(numberToHex(baseSepolia.id));
      case "eth_blockNumber":
        return answer(block.number);
      case "eth_getBlockByNumber": {
        const run = nextBlockRead.run;
        nextBlockRead.run = null;
        run?.();
        await new Promise((done) => setTimeout(done, nodeDelayMs.block));
        return answer(block);
      }
      case "eth_call":
        // `checkComplianceByType`: (false, an empty attestation) — no proof on record.
        return answer(`0x${"00".repeat(32 * 16)}`);
      case "eth_accounts":
        return answer(connected.accounts);
      case "eth_sign": {
        const [address, data] = params as [Address, Hex];
        const wallet = WALLETS.find((entry) => entry.address === getAddress(address));
        if (wallet === undefined) throw new Error("unknown wallet");
        return answer(await wallet.signMessage({ message: { raw: data } }));
      }
      case "eth_signTypedData_v4": {
        const [address, payload] = params as [Address, string];
        const wallet = WALLETS.find((entry) => entry.address === getAddress(address));
        if (wallet === undefined) throw new Error("unknown wallet");
        const { types, ...typed } = JSON.parse(payload) as {
          types: Record<string, { name: string; type: string }[]>;
          primaryType: string;
          domain: Record<string, unknown>;
          message: Record<string, unknown>;
        };
        // As MetaMask: typed data whose domain names another chain than the
        // wallet's active one is refused, never signed.
        const active = getAccount(config).chainId;
        if (Number(typed.domain.chainId) !== active) {
          return json(res, 200, {
            jsonrpc: "2.0",
            id,
            error: {
              code: -32603,
              message: `Provided chainId "${String(typed.domain.chainId)}" must match the active chainId "${String(active)}"`,
            },
          });
        }
        signedOnChain.push(active);
        const { EIP712Domain: _domain, ...messageTypes } = types;
        return answer(await wallet.signTypedData({ ...typed, types: messageTypes }));
      }
      default:
        return json(res, 200, { jsonrpc: "2.0", id, error: { code: -32601, message: method } });
    }
  });
}

/** The wallet's chain at each signature it made. */
const signedOnChain: (number | undefined)[] = [];

/** The wallet the mock connector reports. */
const connected = { accounts: [ALICE.address] as Address[] };

type IssuerMode = "issue" | "unavailable" | "required" | "rate" | "hold";
/** `hold`: the issuer answers only once this is called (then refuses). */
let releaseHeld: (() => void) | null = null;
const modes: { deploy: IssuerMode; world: IssuerMode } = { deploy: "issue", world: "issue" };
let servedRpId = RP_ID;
let idkitLaunches = 0;
let hostFirstParty = true;

/** The deploy's issuer and World ID's: only the answers these tests reach. */
function startIssuer(which: "deploy" | "world"): Promise<Local> {
  return listen(async (path, _body, res) => {
    const mode = modes[which];
    if (path === "/world-id/rp-context") {
      return json(res, 200, {
        app_id: APP_ID,
        action: ACTION,
        environment: "staging",
        rp_context: {
          rp_id: servedRpId,
          nonce: `0x00${"ab".repeat(31)}`,
          created_at: NOW_S,
          expires_at: NOW_S + 300,
          signature: `0x${"cd".repeat(65)}`,
        },
      });
    }
    if (mode === "hold") {
      await new Promise<void>((done) => {
        releaseHeld = done;
      });
      return refuse(res, 503, "UNAVAILABLE");
    }
    if (mode === "unavailable") return refuse(res, 503, "WORLD_ID_UNAVAILABLE", 30);
    if (mode === "required") return refuse(res, 403, "WORLD_ID_REQUIRED");
    if (mode === "rate") return refuse(res, 429, "RATE_LIMITED_HOLDER", 600);
    return refuse(res, 503, "UNAVAILABLE");
  });
}

/** IDKit's launcher contract with scripted statuses. */
let idkit: IdkitPoll["type"] = "waiting_for_connection";
/** Called as the double answers `confirmed` (a wallet switch at that instant). */
let onConfirm: (() => void) | null = null;
const launchDouble: IdkitLauncher = async (launch) => {
  idkitLaunches += 1;
  return {
    connectorURI: "https://world.org/verify?t=wld&i=flow",
    poll: async () => {
      if (idkit !== "confirmed") return { type: idkit };
      onConfirm?.();
      return {
        type: "confirmed",
        result: {
          protocol_version: "3.0",
          nonce: launch.rpContext.nonce,
          action: launch.action,
          environment: launch.environment,
          responses: [
            {
              identifier: "orb",
              signal_hash: walletSignalHash(launch.holder),
              proof: `0x${"12".repeat(256)}`,
              merkle_root: `0x${"34".repeat(32)}`,
              nullifier: `0x${"56".repeat(32)}`,
            },
          ],
        },
      };
    },
  };
};

let node: Local;
let deployIssuer: Local;
let worldIssuer: Local;
let settings: CredentialProofConfig;
let config: Config;
const probe: { state?: CredentialProofState; world?: WorldIdConnectState } = {};

beforeAll(async () => {
  node = await startNode();
  deployIssuer = await startIssuer("deploy");
  worldIssuer = await startIssuer("world");
  const credentialProof = {
    live: true as const,
    chainId: 84532,
    rpcUrl: node.url,
    issuerUrl: deployIssuer.url,
    deployment: DEPLOYMENT,
    worldId: {
      appId: APP_ID,
      rpId: RP_ID,
      action: ACTION,
      environment: "staging" as const,
      issuerUrl: worldIssuer.url,
    },
    providerNames: { "84532": { "4": { catalog: "world-id" as const } } },
  };
  // The widget's chain registry (`credentialProofChain`) reads the configured settings.
  configureWidget({
    apiUrl: "https://api.example.test",
    solverPin: { erc3009Allowlist: [], permit2Allowlist: [], requirePin: true },
    depositAttestationSigner: "",
    peerEnvironment: "staging",
    credentialProof,
  });
  settings = parseCredentialProofSettings(credentialProof, { staging: true });
});

afterAll(async () => {
  await Promise.all([node.close(), deployIssuer.close(), worldIssuer.close()]);
});

beforeEach(async () => {
  idkit = "waiting_for_connection";
  servedRpId = RP_ID;
  idkitLaunches = 0;
  hostFirstParty = true;
  onConfirm = null;
  nodeDelayMs.block = 0;
  nodeDown.on = false;
  nextBlockRead.run = null;
  connected.accounts = [ALICE.address];
  signedOnChain.length = 0;
  modes.deploy = "issue";
  modes.world = "issue";
  for (const local of [node, deployIssuer, worldIssuer]) local.seen.length = 0;
  const chain = { ...baseSepolia, rpcUrls: { default: { http: [node.url] } } };
  const hostWallet = (firstParty: boolean) =>
    createConnector((wagmiConfig) =>
      Object.assign(mock({ accounts: [ALICE.address, BOB.address] })(wagmiConfig), {
        id: HOST_WALLET_ID,
        firstPartyHost: () => firstParty,
      }),
    );
  config = createConfig({
    chains: [chain],
    connectors: [hostWallet(true), hostWallet(false)],
    transports: { [chain.id]: http(node.url) },
  });
});

afterEach(cleanup);

function Flow() {
  const { address } = useAccount();
  const [choice, setChoice] = useState({ proofType: 4 as const, jurisdictionId: 0 });
  const state = useCredentialProof(settings, choice);
  const world = useWorldIdConnect({
    world: settings.worldId,
    deployment: settings.deployment,
    holder: address ?? null,
    prove: state.prove,
    onStart: () => setChoice((current) => ({ ...current, proofType: 4 })),
    launch: launchDouble,
    pollMs: 20,
  });
  probe.state = state;
  probe.world = world;
  return (
    <TrustPicker
      settings={settings}
      choice={choice}
      onChoice={() => undefined}
      state={state}
      nowMs={Date.now()}
      holder={address ?? null}
      onBack={() => undefined}
      world={world}
      inline
    />
  );
}

async function renderFlow() {
  const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <WagmiProvider config={config} reconnectOnMount={false}>
      <QueryClientProvider client={queries}>
        <Flow />
      </QueryClientProvider>
    </WagmiProvider>,
  );
  // Connected after the provider mounted (its hydration starts disconnected).
  const [connector] = config.connectors;
  if (connector === undefined) throw new Error("no connector");
  await act(() => connect(config, { connector }));
  return view;
}

async function renderTrustRow() {
  const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const Row = () => (
    <WagmiProvider config={config} reconnectOnMount={false}>
      <QueryClientProvider client={queries}>
        <TrustRow settings={settings} launchIdkit={launchDouble} />
      </QueryClientProvider>
    </WagmiProvider>
  );
  const view = render(<Row />);
  const [allowed, refused] = config.connectors;
  const connector = hostFirstParty ? allowed : refused;
  if (connector === undefined) throw new Error("no connector");
  await act(() => connect(config, { connector }));
  return view;
}

function refuseConnectedHost(): void {
  const refused = config.connectors[1];
  const current = config.state.current;
  const connection = current === null ? undefined : config.state.connections.get(current);
  if (refused === undefined || connection === undefined) throw new Error("no host connection");
  act(() => {
    config.setState((state) => ({
      ...state,
      current: refused.uid,
      connections: new Map([[refused.uid, { ...connection, connector: refused }]]),
    }));
  });
}

/** Connect, continue past the disclosure, and wait for the QR code. */
async function startWorldId() {
  fireEvent.click(await screen.findByRole("button", { name: "Connect World ID" }));
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  await screen.findByRole("link", { name: "Open simulator" });
}

const prove = () => screen.getByRole("button", { name: /^Prove/ }) as HTMLButtonElement;

describe("World ID with the picker's real flow", () => {
  it("refuses an issuer's mismatched RP id before IDKit starts", async () => {
    servedRpId = "rp_another_portal";
    await renderFlow();
    await waitFor(() => expect(prove().disabled).toBe(false));
    fireEvent.click(await screen.findByRole("button", { name: "Connect World ID" }));
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await screen.findByText("Could not reach World ID.");
    expect(worldIssuer.seen).toEqual(["/world-id/rp-context"]);
    expect(idkitLaunches).toBe(0);
  });

  it("holds the picker's Prove while World asks, then runs the approval through the flow", async () => {
    modes.world = "unavailable";
    await renderFlow();
    await waitFor(() => expect(prove().disabled).toBe(false));
    await startWorldId();
    act(() => {
      idkit = "awaiting_confirmation";
    });
    await screen.findByText("Approve in the simulator.");
    // World ID's steps hold the picker's body: no Prove to take the flow
    // from under World's approval.
    expect(screen.queryByRole("button", { name: /^Prove/ })).toBeNull();
    expect(node.seen).not.toContain("eth_signTypedData_v4");

    act(() => {
      idkit = "confirmed";
    });
    // The approval ran the real flow: chain time, the wallet's signature, World ID's issuer.
    await screen.findByText(/World ID is not answering/, { selector: ".trust-world__line" });
    expect(node.seen).toContain("eth_signTypedData_v4");
    expect(worldIssuer.seen).toEqual(["/world-id/rp-context", "/world-id/credentials"]);
    expect(deployIssuer.seen).toEqual([]);
    // Close hands the body back to the picker's own Prove.
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    await waitFor(() => expect(prove().disabled).toBe(false));
  });

  it("never signs nor posts a proof once the wallet changed", async () => {
    await renderFlow();
    await waitFor(() => expect(prove().disabled).toBe(false));
    await startWorldId();
    // The chain read the flow makes first takes a moment, as a real node's does.
    nodeDelayMs.block = 150;
    // The wallet switches while the flow reads chain time, after World approved:
    // the flow is already running for Alice. Alice stays in the wallet, so only
    // the row's own check can stop her signature.
    onConfirm = () => {
      nextBlockRead.run = () => {
        connected.accounts = [BOB.address, ALICE.address];
        config.connectors[0]?.onAccountsChanged([BOB.address, ALICE.address]);
      };
    };
    act(() => {
      idkit = "confirmed";
    });
    await screen.findByRole("button", { name: "Connect World ID" });
    await new Promise((done) => setTimeout(done, 400));
    expect(node.seen).not.toContain("eth_signTypedData_v4");
    expect(worldIssuer.seen).toEqual(["/world-id/rp-context"]);
  });

  it("keeps a World ID issuer refusal off the deploy issuer's Prove", async () => {
    modes.world = "rate";
    await renderFlow();
    await waitFor(() => expect(probe.state?.checkedAt).not.toBeNull());
    const world = settings.worldId;
    if (world === null || probe.state === undefined) throw new Error("no World ID");
    const renew = worldIdRenewalSource(world, settings.deployment, { own: false });
    const outcome = await act(() => probe.state!.prove(renew));
    expect(outcome).toMatchObject({ kind: "refused", refusal: { code: "RATE_LIMITED_HOLDER" } });
    expect(probe.state.refusalAt(renew.issuer)).toMatchObject({ waiting: true });
    // The deploy issuer's lock is its own: Prove stays live and reaches it.
    expect(probe.state).toMatchObject({ refusal: null, waiting: false });
    expect(prove().disabled).toBe(false);
    await act(() => probe.state!.prove());
    expect(deployIssuer.seen).toEqual(["/credentials"]);
  });

  it("keeps a deploy issuer refusal off a World ID renewal", async () => {
    modes.deploy = "rate";
    modes.world = "required";
    await renderFlow();
    await waitFor(() => expect(probe.state?.checkedAt).not.toBeNull());
    const outcome = await act(() => probe.state!.prove());
    expect(outcome).toMatchObject({ kind: "refused", refusal: { code: "RATE_LIMITED_HOLDER" } });
    expect(probe.state).toMatchObject({ waiting: true });
    expect(prove().disabled).toBe(true);
    const world = settings.worldId;
    if (world === null) throw new Error("no World ID");
    const renew = worldIdRenewalSource(world, settings.deployment, { own: false });
    const renewed = await act(() => probe.state!.prove(renew));
    // Not skipped by the deploy issuer's lock: World ID's issuer answered.
    expect(renewed).toMatchObject({ kind: "refused", refusal: { code: "WORLD_ID_REQUIRED" } });
    expect(worldIssuer.seen).toEqual(["/credentials"]);
  });
});

describe("the credential request's network switch", () => {
  it("switches to the deployment's network before the request signature", async () => {
    // The wallet sits on Sepolia; the deployment is on Base Sepolia. A smart
    // wallet's signature is bound to its current chain, and a typed request
    // names its chain, so the switch comes first.
    const chains = [sepolia, baseSepolia].map((chain) => ({
      ...chain,
      rpcUrls: { default: { http: [node.url] } },
    })) as unknown as readonly [Chain, ...Chain[]];
    config = createConfig({
      chains,
      connectors: [
        createConnector((wagmiConfig) =>
          Object.assign(mock({ accounts: [ALICE.address] })(wagmiConfig), {
            id: HOST_WALLET_ID,
            firstPartyHost: () => true,
          }),
        ),
      ],
      transports: { [sepolia.id]: http(node.url), [baseSepolia.id]: http(node.url) },
    });
    modes.deploy = "rate";
    const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <WagmiProvider config={config} reconnectOnMount={false}>
        <QueryClientProvider client={queries}>
          <Flow />
        </QueryClientProvider>
      </WagmiProvider>,
    );
    const [connector] = config.connectors;
    if (connector === undefined) throw new Error("no connector");
    await act(() => connect(config, { connector, chainId: sepolia.id }));
    await waitFor(() => expect(probe.state?.checkedAt).not.toBeNull());

    const outcome = await act(() => probe.state!.prove());
    expect(outcome).toMatchObject({ kind: "refused", refusal: { code: "RATE_LIMITED_HOLDER" } });
    expect(signedOnChain).toEqual([baseSepolia.id]);
    expect(deployIssuer.seen).toEqual(["/credentials"]);
    expect(getAccount(config).chainId).toBe(baseSepolia.id);
  });

  it("has a wallet that refuses a typed request for another chain, as MetaMask does", async () => {
    // Holds the rule above: without the switch, the request signature fails.
    config = createConfig({
      chains: [sepolia, baseSepolia].map((chain) => ({
        ...chain,
        rpcUrls: { default: { http: [node.url] } },
      })) as unknown as readonly [Chain, ...Chain[]],
      connectors: [mock({ accounts: [ALICE.address] })],
      transports: { [sepolia.id]: http(node.url), [baseSepolia.id]: http(node.url) },
    });
    await connect(config, { connector: config.connectors[0]!, chainId: sepolia.id });
    const typed = credentialRequestTypedData({
      issuer: new URL(deployIssuer.url).origin,
      chainId: baseSepolia.id,
      oracle: settings.deployment.contracts.ERC8262Oracle,
      holder: ALICE.address,
      nonce: `0x${"11".repeat(32)}`,
      issuedAt: NOW_S,
    });
    await expect(signTypedData(config, { account: ALICE.address, ...typed })).rejects.toThrow(
      /must match the active chainId/,
    );
    expect(signedOnChain).toEqual([]);
  });
});

describe("World ID host-wallet admission through TrustRow", () => {
  it("refuses a third-party host before every World or proof side effect", async () => {
    hostFirstParty = false;
    await renderTrustRow();
    fireEvent.click(await screen.findByRole("button", { name: /^Trust:/ }));
    await screen.findByRole("dialog", { name: /^Trust/ });

    expect(screen.queryByRole("button", { name: "Connect World ID" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Open simulator" })).toBeNull();
    expect(worldIssuer.seen).toEqual([]);
    expect(deployIssuer.seen).toEqual([]);
    expect(idkitLaunches).toBe(0);
    expect(node.seen).not.toContain("eth_signTypedData_v4");
  });

  it("moves focus to Back when an allowed host becomes refused", async () => {
    await renderTrustRow();
    fireEvent.click(await screen.findByRole("button", { name: /^Trust:/ }));
    const connect = await screen.findByRole("button", { name: "Connect World ID" });
    connect.focus();
    expect(document.activeElement).toBe(connect);

    refuseConnectedHost();

    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Connect World ID" })).toBeNull(),
    );
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Back" }));
    expect(worldIssuer.seen).toEqual([]);
    expect(deployIssuer.seen).toEqual([]);
    expect(idkitLaunches).toBe(0);
    expect(node.seen).not.toContain("eth_signTypedData_v4");
  });
});

describe("a failed status read", () => {
  it("says the network could not be reached, never viem's first line", async () => {
    nodeDown.on = true;
    const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { result } = renderHook(() => useCredentialProof(settings), {
      wrapper: ({ children }: { children: ReactNode }) => (
        <WagmiProvider config={config} reconnectOnMount={false}>
          <QueryClientProvider client={queries}>{children}</QueryClientProvider>
        </WagmiProvider>
      ),
    });
    const [connector] = config.connectors;
    if (connector === undefined) throw new Error("no connector");
    nodeDown.on = false;
    await act(() => connect(config, { connector }));
    nodeDown.on = true;
    act(() => result.current.refresh());
    await waitFor(() => expect(result.current.statusError).not.toBeNull(), { timeout: 15_000 });
    expect(result.current.statusError).toBe("Network unreachable. Try again.");
  }, 30_000);
});

describe("the Trust row's picker", () => {
  it("says on the row where a proof is once the picker closes mid-flow", async () => {
    modes.deploy = "hold";
    await renderTrustRow();
    fireEvent.click(await screen.findByRole("button", { name: /^Trust:/ }));
    fireEvent.click(await screen.findByRole("button", { name: /^Prove/ }));
    // Asking the issuer (held): the request is signed, the flow waits.
    await waitFor(() => expect(releaseHeld).not.toBeNull(), { timeout: 10_000 });
    fireEvent.keyDown(screen.getByRole("button", { name: "Back" }), { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const row = screen.getByRole("button", { name: /^Trust:/ });
    expect(row.querySelector(".trust-row__word")?.textContent).toBe("Signing...");
    expect(row.getAttribute("aria-label")).toBe("Trust: signing your proof. Open to follow it");
    act(() => releaseHeld?.());
    releaseHeld = null;
    await waitFor(() =>
      expect(row.querySelector(".trust-row__word")?.textContent).not.toBe("Signing..."),
    );
  }, 20_000);

  it.each(["Back", "Escape"])("returns focus to the row after %s", async (how) => {
    await renderTrustRow();
    // The proof read can finish before the picker opens or while it is open.
    const name =
      /^(Trust: reading your proof|Optional; lowers your fee for 24h\. Open to prove\.)$/;
    const row = await screen.findByRole("button", { name });
    fireEvent.click(row);
    const back = await screen.findByRole("button", { name: "Back" });
    if (how === "Back") fireEvent.click(back);
    else fireEvent.keyDown(back, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(row);
    expect(screen.getByRole("button", { name })).toBe(row);
  });
});

describe("requestWorldIdCredential", () => {
  it("refuses a proof for another wallet before the wallet signs", async () => {
    let signed = 0;
    const result = {
      protocol_version: "3.0",
      nonce: `0x00${"ab".repeat(31)}`,
      action: ACTION,
      environment: "staging",
      responses: [
        {
          identifier: "orb",
          signal_hash: walletSignalHash(BOB.address),
          proof: `0x${"12".repeat(256)}`,
          merkle_root: `0x${"34".repeat(32)}`,
          nullifier: `0x${"56".repeat(32)}`,
        },
      ],
    };
    await expect(
      requestWorldIdCredential({
        issuerUrl: worldIssuer.url,
        deployment: settings.deployment,
        holder: ALICE.address,
        sign: async (typed) => {
          signed += 1;
          return ALICE.signTypedData(typed);
        },
        now: NOW_S,
        idkitResult: result,
        action: ACTION,
        environment: "staging",
        providerId: "4",
      }),
    ).rejects.toThrow("World ID returned a proof for another wallet");
    expect(signed).toBe(0);
    expect(worldIssuer.seen).toEqual([]);
  });
});
