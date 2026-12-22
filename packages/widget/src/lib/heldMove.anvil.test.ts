/**
 * "Move to my wallet" (path 4a) on a bare anvil whose chain ID is Base's, so the L1
 * data fee path runs against a stub `GasPriceOracle`. The token is a minimal
 * balanceOf/transfer contract, minted by storage write. Keys are synthetic; the
 * wallet is an anvil dev account.
 */

import {
  createPublicClient,
  createWalletClient,
  defineChain,
  erc20Abi,
  http,
  pad,
  toHex,
  type Address,
  type Chain,
  type Hex,
  type PublicClient,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { deriveStealthKeys, deriveStealthScheme1Keys, type StealthKeys } from "@xochi/signer";
import { ANVIL_KEYS, startAnvil, type LocalAnvil } from "../../../sdk/test/erc8262-local.js";
import { OP_GAS_PRICE_ORACLE, planMove } from "./heldMove.js";
import { moveHeld, type MoveDeps } from "./heldMoveFlow.js";
import { privateDestination, type HeldPayment } from "./restealth.js";

const CHAIN_ID = 8453;
const TOKEN: Address = "0x00000000000000000000000000000000000c0ffe";
/** balanceOf(address) and transfer(address,uint256); balance of `a` at slot `a`. */
const TOKEN_CODE =
  "0x60003560e01c806370a0823114601f578063a9059cbb14602c575b600080fd5b6004355460005260206000f35b3354602435808210601a5790033355602435600435540160043555600160005260206000f3";
const L1_FEE = 10n ** 12n;
/** Returns `L1_FEE` for any call. */
const ORACLE_CODE = `0x64${L1_FEE.toString(16).padStart(10, "0")}60005260206000f3` as Hex;

const walletSignatureKeys = () => deriveStealthKeys(`0x${"1b".repeat(64)}1b`);
const passkeyKeys = () => deriveStealthScheme1Keys(new Uint8Array(32).fill(7));

let node: LocalAnvil | undefined;
let chain: Chain;
let client: PublicClient;
let rpc: <T>(method: string, params: unknown[]) => Promise<T>;
const wallet = privateKeyToAccount(ANVIL_KEYS[1] as Hex);

const hasAnvil = await startAnvil(CHAIN_ID).then(
  (started) => {
    node = started;
    return true;
  },
  () => false,
);
if (!hasAnvil && process.env.CI) throw new Error("anvil is missing; CI must run this suite");

const tokenBalance = (holder: Address) =>
  client.readContract({ address: TOKEN, abi: erc20Abi, functionName: "balanceOf", args: [holder] });

async function heldRow(
  keys: StealthKeys,
  sourceByte: number,
  amount: bigint,
): Promise<HeldPayment> {
  const source = `0x${sourceByte.toString(16).padStart(2, "0").repeat(20)}`;
  const address = privateDestination(keys, source).toLowerCase();
  await rpc("anvil_setStorageAt", [TOKEN, pad(address as Hex), pad(toHex(amount))]);
  return { chainId: CHAIN_ID, address, source, token: TOKEN, amount };
}

function deps(overrides: Partial<MoveDeps> = {}): MoveDeps & { gasSends: bigint[] } {
  const gasSends: bigint[] = [];
  const sender = createWalletClient({
    account: wallet,
    chain,
    transport: http(node!.rpcUrl),
  });
  return {
    client,
    wallet: wallet.address,
    walletChainId: CHAIN_ID,
    switchChain: async () => undefined,
    sendGas: async (to, value) => {
      gasSends.push(value);
      return sender.sendTransaction({ to, value, chain });
    },
    isRejection: () => false,
    inFlight: new Map(),
    gasSends,
    ...overrides,
  };
}

describe.skipIf(!hasAnvil)("held move on anvil (path 4a)", () => {
  beforeAll(async () => {
    chain = defineChain({
      id: CHAIN_ID,
      name: "anvil-base",
      nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
      rpcUrls: { default: { http: [node!.rpcUrl] } },
    });
    client = createPublicClient({ chain, transport: http(node!.rpcUrl), pollingInterval: 50 });
    rpc = (method, params) => client.request({ method, params } as never);
    await rpc("anvil_setCode", [TOKEN, TOKEN_CODE]);
    await rpc("anvil_setCode", [OP_GAS_PRICE_ORACLE, ORACLE_CODE]);
  });
  afterAll(async () => {
    await node?.stop();
  });

  it.each([
    ["wallet-signature", walletSignatureKeys],
    ["passkey", passkeyKeys],
  ] as const)("moves a held row to the wallet (%s identity)", async (_name, keysOf) => {
    const keys = keysOf();
    const row = await heldRow(keys, keysOf === passkeyKeys ? 0x22 : 0x11, 5_000_000n);
    const before = await tokenBalance(wallet.address);
    const plan = await planMove(client, row, wallet.address);
    if (typeof plan === "string") throw new Error(plan);
    // Base: twice the oracle's L1 data fee is in the cost.
    expect(plan.costWei).toBe(plan.tx.gas * plan.tx.maxFeePerGas + 2n * L1_FEE);
    expect(plan.shortfallWei).toBe(plan.costWei);

    const d = deps();
    const result = await moveHeld(row, keys, d);
    expect(result.moved).toBe(true);
    expect(d.gasSends).toEqual([plan.shortfallWei]);
    expect((await tokenBalance(wallet.address)) - before).toBe(5_000_000n);
    expect(await tokenBalance(row.address as Address)).toBe(0n);
    // A little ETH stays at P'' (headroom; anvil charges no L1 fee).
    const remainder = await client.getBalance({ address: row.address as Address });
    expect(remainder).toBeGreaterThan(0n);
    expect(remainder).toBeLessThan(plan.costWei);
  });

  it("retries after the gas landed without sending gas again", async () => {
    const keys = walletSignatureKeys();
    const row = await heldRow(keys, 0x33, 7_000_000n);
    let broken = true;
    const flaky = new Proxy(client, {
      get(target, prop, receiver) {
        if (prop === "sendRawTransaction" && broken)
          return async () => {
            broken = false;
            throw new Error("tab closed");
          };
        return Reflect.get(target, prop, receiver) as unknown;
      },
    });
    const first = deps({ client: flaky });
    expect(await moveHeld(row, keys, first)).toEqual({ moved: false, reason: "failed" });
    expect(first.gasSends).toHaveLength(1);
    expect(await tokenBalance(row.address as Address)).toBe(7_000_000n);

    // A fresh tab: nothing in flight, the gas is already at P''.
    const retry = deps();
    expect((await moveHeld(row, keys, retry)).moved).toBe(true);
    expect(retry.gasSends).toEqual([]);
    expect(await tokenBalance(row.address as Address)).toBe(0n);
  });

  it("tops up only the shortfall", async () => {
    const keys = walletSignatureKeys();
    const row = await heldRow(keys, 0x44, 1_000_000n);
    const plan = await planMove(client, row, wallet.address);
    if (typeof plan === "string") throw new Error(plan);
    const partial = plan.costWei / 3n;
    await rpc("anvil_setBalance", [row.address, toHex(partial)]);
    const d = deps();
    expect((await moveHeld(row, keys, d)).moved).toBe(true);
    expect(d.gasSends).toHaveLength(1);
    expect(d.gasSends[0]!).toBeLessThanOrEqual(plan.costWei - partial + plan.costWei / 10n);
    expect(d.gasSends[0]!).toBeGreaterThan(0n);
  });

  it("refuses a wallet with no ETH for gas, sending nothing", async () => {
    const keys = walletSignatureKeys();
    const row = await heldRow(keys, 0x55, 1_000_000n);
    const empty = privateKeyToAccount(`0x${"5e".repeat(32)}`);
    const d = deps({ wallet: empty.address });
    expect(await moveHeld(row, keys, d)).toEqual({ moved: false, reason: "no_gas" });
    expect(d.gasSends).toEqual([]);
    expect(await tokenBalance(row.address as Address)).toBe(1_000_000n);
  });

  it("moves several held rows one at a time", async () => {
    const keys = passkeyKeys();
    const rows = [await heldRow(keys, 0x66, 1n), await heldRow(keys, 0x77, 2n)];
    const before = await tokenBalance(wallet.address);
    const d = deps();
    for (const row of rows) expect((await moveHeld(row, keys, d)).moved).toBe(true);
    expect(d.gasSends).toHaveLength(2);
    expect((await tokenBalance(wallet.address)) - before).toBe(3n);
  });

  it("refuses keys that do not own the row", async () => {
    const row = await heldRow(walletSignatureKeys(), 0x88, 1n);
    const d = deps();
    expect(await moveHeld(row, passkeyKeys(), d)).toEqual({ moved: false, reason: "failed" });
    expect(d.gasSends).toEqual([]);
  });
});
