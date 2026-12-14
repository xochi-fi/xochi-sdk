/// <reference lib="esnext.promise" />
// @vitest-environment jsdom

/**
 * usePermit approves only the canonical Permit2 contract (SPEC §2.3), and its
 * approval state and `ensureApproval` come from ONE allowance read.
 *
 * A served pull whose domain names any other contract must be refused, never
 * approved, even though @xochi/client already refuses such a quote at ingest.
 * The payment copy says "no gas needed" only
 * when `approval` is `covered`, and `ensureApproval` sends the gasful
 * `approve(Permit2)` only when a refetch of that same read is short. These run
 * the hook against a one-wallet Base whose allowance moves when an approve is
 * sent, so the copy is seen flipping from the chain, not from a flag.
 */

import { describe, it, expect, vi, afterEach } from "vitest";
import { render, renderHook, waitFor, act, cleanup } from "@testing-library/react";
import type { ReactNode } from "react";
import { WagmiProvider, createConfig, type Config } from "wagmi";
import { base, mainnet } from "wagmi/chains";
import { injected, mock } from "wagmi/connectors";
import { connect, disconnect } from "@wagmi/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { custom, decodeFunctionData, erc20Abi, maxUint256, numberToHex, toHex } from "viem";
import { PERMIT2_ADDRESS } from "@xochi/signer";
import { usePermit, type UsePermitReturn, type UsePermitParams } from "./usePermit.js";
import type { Eip712TypedData } from "../types/intent.js";

const WALLET = "0x1111111111111111111111111111111111111111" as const;
/** WETH on Base: no ERC-3009, so the pull is Permit2 either way. */
const TOKEN = "0x4200000000000000000000000000000000000006";
const USDT = "0xdAC17F958D2ee523a2206206994597C13D831ec7";
const AMOUNT = 1_000_000_000_000_000_000n;
const TX_HASH = `0x${"ab".repeat(32)}` as const;
const FOREIGN = `0x${"66".repeat(20)}`;
/** Where the mock connector forwards the wallet's own requests (the approve). */
const RPC = "http://permit-chain.invalid/rpc";

const permit2Pull = (domain: Eip712TypedData["domain"], token = TOKEN): Eip712TypedData => ({
  domain,
  types: { PermitWitnessTransferFrom: [{ name: "spender", type: "address" }] },
  primaryType: "PermitWitnessTransferFrom",
  message: { permitted: { token, amount: AMOUNT.toString() } },
});

const VERSIONED = permit2Pull({
  name: "Permit2",
  version: "1",
  chainId: base.id,
  verifyingContract: PERMIT2_ADDRESS,
});

const permitParams = (overrides: Partial<UsePermitParams> = {}): UsePermitParams => ({
  token: TOKEN,
  chainId: base.id,
  pullAuthorization: VERSIONED,
  amount: AMOUNT.toString(),
  approvalContext: "quote-1",
  ...overrides,
});

/** The `data` of the one call object in an `eth_call` / `eth_sendTransaction`. */
const callData = (params: unknown): `0x${string}` => {
  const tx: unknown = Array.isArray(params) ? params[0] : undefined;
  if (tx && typeof tx === "object" && "data" in tx && typeof tx.data === "string") {
    return tx.data as `0x${string}`;
  }
  throw new Error("permit chain: call without data");
};

const plainWallet = () => mock({ accounts: [WALLET], features: { reconnect: true } });

/** How the EIP-5792 wallet node answers. */
interface BatchWallet {
  /** `wallet_getCapabilities`: refused with 4200 (an older bridge), or this `atomic.status`. */
  capabilities: "refused" | "supported" | "ready";
  /** `wallet_sendCalls`: runs the batch, or refuses it with this EIP-1193 / EIP-5792 code. */
  sendCalls: "run" | number;
  /** How a batch that ran ends: both calls mined, or both reverted (atomic). */
  outcome: "success" | "failure";
}

const rpcError = (code: number, message: string) => Object.assign(new Error(message), { code });

/**
 * A wallet node, not wagmi's mock: an EIP-1193 provider behind wagmi's own
 * `injected` connector that answers the three EIP-5792 methods itself, as a
 * batching wallet does, and runs a batch atomically against the chain below
 * (every call mined, or none). Everything else goes to that chain.
 */
function batchWallet(
  chain: (args: { method: string; params?: unknown }) => Promise<unknown>,
  chainId: number,
  behaviour: BatchWallet,
  record: { batches: number[]; methods: string[] },
) {
  const batches = new Map<string, "success" | "failure">();
  const provider = {
    async request({ method, params }: { method: string; params?: unknown }): Promise<unknown> {
      record.methods.push(method);
      switch (method) {
        case "wallet_getCapabilities":
          if (behaviour.capabilities === "refused") {
            throw rpcError(4200, "Unsupported method: wallet_getCapabilities");
          }
          return { [numberToHex(chainId)]: { atomic: { status: behaviour.capabilities } } };
        case "wallet_sendCalls": {
          if (behaviour.sendCalls !== "run") throw rpcError(behaviour.sendCalls, "batch refused");
          const [batch] = params as [{ calls: Array<{ to: string; data: string }>; from: string }];
          record.batches.push(batch.calls.length);
          if (behaviour.outcome === "success") {
            for (const call of batch.calls) {
              await chain({
                method: "eth_sendTransaction",
                params: [{ ...call, from: batch.from }],
              });
            }
          }
          const id = `0x${String(batches.size + 1).padStart(64, "0")}`;
          batches.set(id, behaviour.outcome);
          return { id };
        }
        case "wallet_getCallsStatus": {
          const [id] = params as [string];
          const outcome = batches.get(id);
          if (outcome === undefined) throw rpcError(5730, "unknown bundle id");
          return {
            version: "2.0.0",
            id,
            chainId: numberToHex(chainId),
            atomic: true,
            status: outcome === "success" ? 200 : 500,
            receipts:
              outcome === "success"
                ? [
                    {
                      logs: [],
                      status: "0x1",
                      blockHash: `0x${"cd".repeat(32)}`,
                      blockNumber: "0x2",
                      gasUsed: "0xb5d4",
                      transactionHash: TX_HASH,
                    },
                  ]
                : [],
          };
        }
        case "wallet_switchEthereumChain":
          return null;
        default:
          return chain({ method, params });
      }
    },
    on: () => undefined,
    removeListener: () => undefined,
  };
  return injected({
    target: () => ({ id: "batch-wallet", name: "Batch wallet", provider: provider as never }),
  });
}

/**
 * A Base with one wallet and one token. `allowance` is what the token reports
 * for (wallet, spender); an `approve` moves it, unless the chain is set to
 * revert approvals, in which case the receipt says so and nothing moves.
 * Records the spender of every `allowance` read and every `approve` sent.
 */
function permitChain(
  initial: bigint,
  {
    reverts = false,
    zeroFirst = false,
    chainId = base.id as number,
    token = TOKEN,
    wallet = undefined as BatchWallet | undefined,
  } = {},
) {
  const state = {
    allowance: initial,
    reportedAllowance: null as bigint | null,
    reads: [] as string[],
    approvals: [] as Array<{ spender: string; value: bigint }>,
    readGate: null as Promise<void> | null,
    receiptGate: null as Promise<void> | null,
    /** Call counts of the EIP-5792 batches the wallet was asked to send. */
    batches: [] as number[],
    /** Every request the wallet node saw. */
    methods: [] as string[],
  };
  const request = async ({ method, params }: { method: string; params?: unknown }) => {
    switch (method) {
      case "eth_chainId":
        return numberToHex(chainId);
      case "eth_accounts":
      case "eth_requestAccounts":
        return [WALLET];
      case "eth_getCode":
        return "0x";
      case "eth_blockNumber":
        return "0x2";
      case "eth_call": {
        const call = decodeFunctionData({ abi: erc20Abi, data: callData(params) });
        if (call.functionName !== "allowance")
          throw new Error(`permit chain: ${call.functionName}`);
        state.reads.push(call.args[1]);
        if (state.readGate) await state.readGate;
        return toHex(state.reportedAllowance ?? state.allowance, { size: 32 });
      }
      case "eth_sendTransaction": {
        const call = decodeFunctionData({ abi: erc20Abi, data: callData(params) });
        if (call.functionName !== "approve") throw new Error(`permit chain: ${call.functionName}`);
        const [spender, value] = call.args;
        state.approvals.push({ spender, value });
        if (zeroFirst && state.allowance > 0n && value > 0n) {
          throw new Error("zero-first token: reset the non-zero allowance before approving");
        }
        if (!reverts) state.allowance = value;
        return toHex(BigInt(state.approvals.length), { size: 32 });
      }
      case "eth_getTransactionReceipt": {
        if (state.receiptGate) await state.receiptGate;
        return {
          blockHash: `0x${"cd".repeat(32)}`,
          blockNumber: "0x2",
          contractAddress: null,
          cumulativeGasUsed: "0xb5d4",
          effectiveGasPrice: "0x1",
          from: WALLET,
          gasUsed: "0xb5d4",
          logs: [],
          logsBloom: `0x${"00".repeat(256)}`,
          status: reverts ? "0x0" : "0x1",
          to: token,
          transactionHash: Array.isArray(params) ? params[0] : TX_HASH,
          transactionIndex: "0x0",
          type: "0x2",
        };
      }
      default:
        throw new Error(`permit chain: no RPC for ${method}`);
    }
  };
  // The mock connector sends the wallet's own requests to the chain's RPC URL
  // over `fetch`, past the config's transports; answer them from the same chain.
  vi.stubGlobal("fetch", async (_input: RequestInfo | URL, init?: RequestInit) => {
    const body: unknown = JSON.parse(typeof init?.body === "string" ? init.body : "{}");
    const rpc = body && typeof body === "object" ? body : {};
    const method = "method" in rpc && typeof rpc.method === "string" ? rpc.method : "";
    const id = "id" in rpc ? rpc.id : 0;
    const payload = await request({ method, params: "params" in rpc ? rpc.params : undefined })
      .then((result) => ({ jsonrpc: "2.0", id, result }))
      .catch((err: Error) => ({
        jsonrpc: "2.0",
        id,
        error: { code: -32601, message: err.message },
      }));
    return new Response(JSON.stringify(payload), {
      headers: { "content-type": "application/json" },
    });
  });
  const config: Config = createConfig({
    chains: [
      { ...base, rpcUrls: { default: { http: [RPC] } } },
      { ...mainnet, rpcUrls: { default: { http: [RPC] } } },
    ],
    connectors: [wallet ? batchWallet(request, chainId, wallet, state) : plainWallet()],
    storage: null,
    transports: { [base.id]: custom({ request }), [mainnet.id]: custom({ request }) },
    batch: { multicall: false },
  });
  return { state, config };
}

async function renderPermit(
  config: Config,
  params: UsePermitParams = permitParams(),
  reactStrictMode = false,
) {
  await connect(config, { connector: config.connectors[0], chainId: params.chainId });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <WagmiProvider config={config}>
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    </WagmiProvider>
  );
  return renderHook((params: UsePermitParams) => usePermit(params), {
    wrapper,
    initialProps: params,
    reactStrictMode,
  });
}

async function approve(result: { current: UsePermitReturn }) {
  let approved: boolean | undefined;
  await act(async () => {
    approved = await result.current.ensureApproval(AMOUNT);
  });
  return approved;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("usePermit approves only the canonical Permit2", () => {
  it("approves the canonical Permit2 for a served domain with no version", async () => {
    // Permit2's EIP-712 domain has no `version` (spec 0.11.0, client 0.1.6).
    const { state, config } = permitChain(0n);
    const { result } = await renderPermit(
      config,
      permitParams({
        pullAuthorization: permit2Pull({
          name: "Permit2",
          chainId: base.id,
          verifyingContract: PERMIT2_ADDRESS,
        }),
      }),
    );
    await waitFor(() => expect(result.current.approval).toBe("required"));

    expect(await approve(result)).toBe(true);
    expect(new Set(state.reads)).toEqual(new Set([PERMIT2_ADDRESS]));
    expect(state.approvals).toEqual([{ spender: PERMIT2_ADDRESS, value: maxUint256 }]);
  });

  it("refuses a served domain that names another contract, sending nothing", async () => {
    const errors = vi.spyOn(console, "error");
    const { state, config } = permitChain(0n);
    const { result } = await renderPermit(
      config,
      permitParams({
        pullAuthorization: permit2Pull({
          name: "Permit2",
          chainId: base.id,
          verifyingContract: FOREIGN,
        }),
      }),
    );

    expect(await approve(result)).toBe(false);
    expect(state.reads).toEqual([]);
    expect(state.approvals).toEqual([]);
    expect(result.current.approval).toBe("unknown");
    expect(errors).toHaveBeenCalledWith(expect.stringContaining("[usePermit] Refusing to approve"));
  });
});

describe("usePermit approval state", () => {
  it("flips to covered from the chain once the approval mines", async () => {
    const { state, config } = permitChain(0n);
    const { result } = await renderPermit(config);
    await waitFor(() => expect(result.current.approval).toBe("required"));

    expect(await approve(result)).toBe(true);
    expect(state.approvals).toEqual([{ spender: PERMIT2_ADDRESS, value: maxUint256 }]);
    await waitFor(() => expect(result.current.approval).toBe("covered"));
  });

  it("sends nothing when the allowance the copy shows already covers the amount", async () => {
    const { state, config } = permitChain(AMOUNT);
    const { result } = await renderPermit(config);
    await waitFor(() => expect(result.current.approval).toBe("covered"));

    expect(await approve(result)).toBe(true);
    expect(state.approvals).toEqual([]);
  });

  it("aborts on a reverted approval and keeps saying gas is needed", async () => {
    const errors = vi.spyOn(console, "error");
    const { state, config } = permitChain(0n, { reverts: true });
    const { result } = await renderPermit(config);
    await waitFor(() => expect(result.current.approval).toBe("required"));

    expect(await approve(result)).toBe(false);
    expect(state.approvals).toHaveLength(1);
    expect(result.current.approval).toBe("required");
    expect(errors).toHaveBeenCalledWith("[usePermit] Permit2 approval failed:", expect.any(Error));
  });
});

describe("Permit2 approve-once policy", () => {
  it("approves Permit2 once by default, so the next swap needs no approval", async () => {
    const { state, config } = permitChain(0n);
    const { result } = await renderPermit(config);
    expect(result.current.unlimitedApproval).toBe(true);
    expect(await approve(result)).toBe(true);
    expect(state.approvals).toEqual([{ spender: PERMIT2_ADDRESS, value: maxUint256 }]);
    await waitFor(() => expect(result.current.approval).toBe("covered"));
    expect(await approve(result)).toBe(true);
    expect(state.approvals).toHaveLength(1);
  });

  it("sends the machine's raw integer when the user chose exact", async () => {
    const { state, config } = permitChain(0n);
    const { result } = await renderPermit(config);
    act(() => result.current.setUnlimitedApproval(false));
    const machineAmount = AMOUNT + 123n;
    await act(async () => {
      expect(await result.current.ensureApproval(machineAmount)).toBe(true);
    });
    expect(state.approvals).toEqual([{ spender: PERMIT2_ADDRESS, value: machineAmount }]);
  });

  it("keeps an exact choice after the approval, so a later swap stays exact", async () => {
    const { state, config } = permitChain(0n);
    const { result } = await renderPermit(config);
    act(() => result.current.setUnlimitedApproval(false));
    expect(await approve(result)).toBe(true);
    expect(result.current.unlimitedApproval).toBe(false);
    state.allowance = 0n;
    expect(await approve(result)).toBe(true);
    expect(state.approvals).toEqual([
      { spender: PERMIT2_ADDRESS, value: AMOUNT },
      { spender: PERMIT2_ADDRESS, value: AMOUNT },
    ]);
  });

  it.each([
    ["amount", { amount: (AMOUNT + 1n).toString() }],
    ["token", { token: FOREIGN }],
    ["chain", { chainId: mainnet.id }],
    ["quote", { approvalContext: "quote-2" }],
    ["disabled origin", { enabled: false }],
  ] satisfies Array<[string, Partial<UsePermitParams>]>)(
    "never widens an exact choice back to unlimited on %s changes",
    async (_name, changed) => {
      const { state, config } = permitChain(0n);
      const { result, rerender } = await renderPermit(config);
      act(() => result.current.setUnlimitedApproval(false));
      rerender(permitParams(changed));
      expect(result.current.unlimitedApproval).toBe(false);
      rerender(permitParams());
      expect(result.current.unlimitedApproval).toBe(false);
      expect(await approve(result)).toBe(true);
      expect(state.approvals).toEqual([{ spender: PERMIT2_ADDRESS, value: AMOUNT }]);
    },
  );

  it("keeps an exact choice when the owner disconnects and reconnects", async () => {
    const { state, config } = permitChain(0n);
    const { result } = await renderPermit(config);
    act(() => result.current.setUnlimitedApproval(false));
    await act(async () => {
      await disconnect(config);
    });
    await act(async () => {
      await connect(config, { connector: config.connectors[0], chainId: base.id });
    });
    expect(result.current.unlimitedApproval).toBe(false);
    expect(await approve(result)).toBe(true);
    expect(state.approvals).toEqual([{ spender: PERMIT2_ADDRESS, value: AMOUNT }]);
  });

  it("keeps an exact choice across reset and a reverted approval", async () => {
    const { state, config } = permitChain(0n, { reverts: true });
    const { result } = await renderPermit(config);
    act(() => result.current.setUnlimitedApproval(false));
    act(() => result.current.reset());
    expect(await approve(result)).toBe(false);
    expect(await approve(result)).toBe(false);
    expect(result.current.unlimitedApproval).toBe(false);
    expect(state.approvals).toEqual([
      { spender: PERMIT2_ADDRESS, value: AMOUNT },
      { spender: PERMIT2_ADDRESS, value: AMOUNT },
    ]);
  });

  it.each([AMOUNT, maxUint256])(
    "leaves sufficient existing allowance %s unchanged",
    async (allowance) => {
      const { state, config } = permitChain(allowance);
      const { result } = await renderPermit(config);
      await waitFor(() => expect(result.current.approval).toBe("covered"));
      expect(await approve(result)).toBe(true);
      expect(state.allowance).toBe(allowance);
      expect(state.approvals).toEqual([]);
    },
  );

  it("isolates the exact choice between mounted hook instances", async () => {
    const first = permitChain(0n);
    const { result: firstResult, unmount } = await renderPermit(first.config);
    act(() => firstResult.current.setUnlimitedApproval(false));
    unmount();
    const second = permitChain(0n);
    const { result } = await renderPermit(second.config);
    expect(result.current.unlimitedApproval).toBe(true);
    expect(await approve(result)).toBe(true);
    expect(second.state.approvals).toEqual([{ spender: PERMIT2_ADDRESS, value: maxUint256 }]);
  });

  it("does not send an approval after reset while an allowance read was pending", async () => {
    const { state, config } = permitChain(0n);
    const { result } = await renderPermit(config);
    await waitFor(() => expect(result.current.approval).toBe("required"));
    const { promise, resolve: releaseRead } = Promise.withResolvers<void>();
    state.readGate = promise;
    let pending!: Promise<boolean>;
    act(() => {
      pending = result.current.ensureApproval(AMOUNT);
    });
    act(() => result.current.reset());
    let approved: boolean | undefined;
    await act(async () => {
      releaseRead();
      approved = await pending;
    });
    expect(approved).toBe(false);
    expect(state.approvals).toEqual([]);
  });

  it("approves normally after StrictMode replays mount effects", async () => {
    const { state, config } = permitChain(0n);
    const { result } = await renderPermit(config, permitParams(), true);
    await waitFor(() => expect(result.current.approval).toBe("required"));
    expect(await approve(result)).toBe(true);
    expect(state.approvals).toEqual([{ spender: PERMIT2_ADDRESS, value: maxUint256 }]);
  });

  it("abandons a held allowance read when the hook unmounts but providers remain", async () => {
    const { state, config } = permitChain(0n);
    await connect(config, { connector: config.connectors[0], chainId: base.id });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    let permit!: UsePermitReturn;
    function PermitProbe() {
      permit = usePermit(permitParams());
      return null;
    }
    function Providers({ showPermit }: { showPermit: boolean }) {
      return (
        <WagmiProvider config={config}>
          <QueryClientProvider client={queryClient}>
            {showPermit && <PermitProbe />}
          </QueryClientProvider>
        </WagmiProvider>
      );
    }
    const { rerender } = render(<Providers showPermit />);
    await waitFor(() => expect(permit.approval).toBe("required"));
    const { promise, resolve: releaseRead } = Promise.withResolvers<void>();
    state.readGate = promise;
    const readsBeforeApproval = state.reads.length;
    let pending!: Promise<boolean>;
    act(() => {
      pending = permit.ensureApproval(AMOUNT);
    });
    await waitFor(() => expect(state.reads.length).toBeGreaterThan(readsBeforeApproval));
    rerender(<Providers showPermit={false} />);

    let approved: boolean | undefined;
    await act(async () => {
      releaseRead();
      approved = await pending;
    });
    expect(approved).toBe(false);
    expect(state.approvals).toEqual([]);
    expect(state.allowance).toBe(0n);
  });

  it.each([false, true])(
    "resets a short mainnet USDT allowance before approving, unlimited=%s",
    async (unlimited) => {
      const { state, config } = permitChain(AMOUNT - 1n, {
        zeroFirst: true,
        chainId: mainnet.id,
        token: USDT,
      });
      const { result } = await renderPermit(
        config,
        permitParams({
          token: USDT,
          chainId: mainnet.id,
          pullAuthorization: permit2Pull(
            {
              name: "Permit2",
              chainId: mainnet.id,
              verifyingContract: PERMIT2_ADDRESS,
            },
            USDT,
          ),
        }),
      );
      await waitFor(() => expect(result.current.approval).toBe("required"));
      expect(result.current.approvalMayNeedReset).toBe(true);
      if (!unlimited) act(() => result.current.setUnlimitedApproval(false));

      expect(await approve(result)).toBe(true);
      expect(state.approvals).toEqual([
        { spender: PERMIT2_ADDRESS, value: 0n },
        { spender: PERMIT2_ADDRESS, value: unlimited ? maxUint256 : AMOUNT },
      ]);
      expect(state.allowance).toBe(unlimited ? maxUint256 : AMOUNT);
      expect(result.current.unlimitedApproval).toBe(unlimited);
    },
  );

  it.each([0n, AMOUNT, maxUint256])(
    "does not reset mainnet USDT allowance %s unnecessarily",
    async (initial) => {
      const { state, config } = permitChain(initial, {
        zeroFirst: true,
        chainId: mainnet.id,
        token: USDT,
      });
      const { result } = await renderPermit(
        config,
        permitParams({
          token: USDT,
          chainId: mainnet.id,
          pullAuthorization: permit2Pull(
            {
              name: "Permit2",
              chainId: mainnet.id,
              verifyingContract: PERMIT2_ADDRESS,
            },
            USDT,
          ),
        }),
      );
      await waitFor(() =>
        expect(result.current.approval).toBe(initial >= AMOUNT ? "covered" : "required"),
      );
      expect(result.current.approvalMayNeedReset).toBe(false);
      expect(await approve(result)).toBe(true);
      expect(state.approvals).toEqual(
        initial >= AMOUNT ? [] : [{ spender: PERMIT2_ADDRESS, value: maxUint256 }],
      );
    },
  );

  it("updates a normal token's short allowance without a zero reset", async () => {
    const { state, config } = permitChain(AMOUNT - 1n);
    const { result } = await renderPermit(config);
    expect(await approve(result)).toBe(true);
    expect(state.approvals).toEqual([{ spender: PERMIT2_ADDRESS, value: maxUint256 }]);
  });

  it.each(["reset", "unmount", "context"] as const)(
    "does not send the second USDT approval after %s during the reset receipt",
    async (abandon) => {
      const { state, config } = permitChain(AMOUNT - 1n, {
        zeroFirst: true,
        chainId: mainnet.id,
        token: USDT,
      });
      const params = permitParams({
        token: USDT,
        chainId: mainnet.id,
        pullAuthorization: permit2Pull(
          {
            name: "Permit2",
            chainId: mainnet.id,
            verifyingContract: PERMIT2_ADDRESS,
          },
          USDT,
        ),
      });
      const { result, rerender, unmount } = await renderPermit(config, params);
      await waitFor(() => expect(result.current.approval).toBe("required"));
      const { promise, resolve: releaseReceipt } = Promise.withResolvers<void>();
      state.receiptGate = promise;
      let pending!: Promise<boolean>;
      act(() => {
        pending = result.current.ensureApproval(AMOUNT);
      });
      await waitFor(() =>
        expect(state.approvals).toEqual([{ spender: PERMIT2_ADDRESS, value: 0n }]),
      );
      if (abandon === "unmount") unmount();
      else if (abandon === "context") rerender({ ...params, approvalContext: "replacement" });
      else act(() => result.current.reset());

      let approved: boolean | undefined;
      await act(async () => {
        releaseReceipt();
        approved = await pending;
      });
      expect(approved).toBe(false);
      expect(state.approvals).toEqual([{ spender: PERMIT2_ADDRESS, value: 0n }]);
      expect(state.allowance).toBe(0n);
    },
  );
  it("stops when the USDT reset receipt reverts", async () => {
    const { state, config } = permitChain(AMOUNT - 1n, {
      zeroFirst: true,
      reverts: true,
      chainId: mainnet.id,
      token: USDT,
    });
    const { result } = await renderPermit(
      config,
      permitParams({
        token: USDT,
        chainId: mainnet.id,
        pullAuthorization: permit2Pull(
          {
            name: "Permit2",
            chainId: mainnet.id,
            verifyingContract: PERMIT2_ADDRESS,
          },
          USDT,
        ),
      }),
    );
    await waitFor(() => expect(result.current.approval).toBe("required"));
    expect(await approve(result)).toBe(false);
    expect(state.approvals).toEqual([{ spender: PERMIT2_ADDRESS, value: 0n }]);
    expect(state.allowance).toBe(AMOUNT - 1n);
  });

  const BATCHES: BatchWallet = { capabilities: "supported", sendCalls: "run", outcome: "success" };
  const usdtWith = async (wallet: BatchWallet, initial = AMOUNT - 1n) => {
    const chain = permitChain(initial, {
      zeroFirst: true,
      chainId: mainnet.id,
      token: USDT,
      wallet,
    });
    const rendered = await renderPermit(
      chain.config,
      permitParams({
        token: USDT,
        chainId: mainnet.id,
        pullAuthorization: permit2Pull(
          { name: "Permit2", chainId: mainnet.id, verifyingContract: PERMIT2_ADDRESS },
          USDT,
        ),
      }),
    );
    if (initial < AMOUNT) {
      await waitFor(() => expect(rendered.result.current.approval).toBe("required"));
    }
    return { ...chain, result: rendered.result };
  };
  const separately = (value: bigint) => [
    { spender: PERMIT2_ADDRESS, value: 0n },
    { spender: PERMIT2_ADDRESS, value },
  ];

  it.each([false, true])(
    "sends the USDT reset and the approval as one atomic batch where the wallet batches, unlimited=%s",
    async (unlimited) => {
      const { state, result } = await usdtWith(BATCHES);
      if (!unlimited) act(() => result.current.setUnlimitedApproval(false));

      expect(await approve(result)).toBe(true);
      // One prompt: a batch of the reset and the approval, in that order.
      expect(state.batches).toEqual([2]);
      expect(state.methods.filter((m) => m === "eth_sendTransaction")).toEqual([]);
      expect(state.approvals).toEqual(separately(unlimited ? maxUint256 : AMOUNT));
      expect(state.allowance).toBe(unlimited ? maxUint256 : AMOUNT);
    },
  );

  it.each([
    ["an account upgrade (`ready`)", { ...BATCHES, capabilities: "ready" as const }],
    ["a 4200 from an older bridge", { ...BATCHES, capabilities: "refused" as const }],
  ])("sends two transactions when the wallet offers %s", async (_case, wallet) => {
    const info = vi.spyOn(console, "info");
    const { state, result } = await usdtWith(wallet);
    expect(await approve(result)).toBe(true);
    expect(state.methods).toContain("wallet_getCapabilities");
    expect(state.batches).toEqual([]);
    expect(state.methods.filter((m) => m === "eth_sendTransaction")).toHaveLength(2);
    expect(state.approvals).toEqual(separately(maxUint256));
    if (wallet.capabilities === "refused") {
      expect(info).toHaveBeenCalledWith(
        expect.stringContaining("[atomicBatch]"),
        expect.any(Error),
      );
    }
  });

  it.each([5700, 5710, 5750, 5760, 4200])(
    "falls back to two transactions when the wallet refuses the batch itself (%i)",
    async (code) => {
      const warn = vi.spyOn(console, "warn");
      const { state, result } = await usdtWith({ ...BATCHES, sendCalls: code });
      expect(await approve(result)).toBe(true);
      expect(state.methods).toContain("wallet_sendCalls");
      expect(state.methods.filter((m) => m === "eth_sendTransaction")).toHaveLength(2);
      expect(state.approvals).toEqual(separately(maxUint256));
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining("sending the reset and approval separately"),
        expect.any(Error),
      );
    },
  );

  it("stops, with no second prompt, when the user rejects the batch", async () => {
    const { state, result } = await usdtWith({ ...BATCHES, sendCalls: 4001 });
    expect(await approve(result)).toBe(false);
    expect(state.methods).not.toContain("eth_sendTransaction");
    expect(state.approvals).toEqual([]);
    expect(result.current.approval).toBe("required");
  });

  it("refuses a batch that failed on chain: nothing moved, and the copy still says approval", async () => {
    const errors = vi.spyOn(console, "error");
    const { state, result } = await usdtWith({ ...BATCHES, outcome: "failure" });
    expect(await approve(result)).toBe(false);
    expect(state.batches).toEqual([2]);
    expect(state.approvals).toEqual([]);
    expect(state.allowance).toBe(AMOUNT - 1n);
    expect(state.methods).not.toContain("eth_sendTransaction");
    await waitFor(() => expect(result.current.approval).toBe("required"));
    expect(errors).toHaveBeenCalledWith(
      "[usePermit] Permit2 approval failed:",
      expect.objectContaining({ message: expect.stringContaining("batch") }),
    );
  });

  it("batches nothing for a normal token or a zero USDT allowance", async () => {
    const normal = permitChain(0n, { wallet: BATCHES });
    const { result } = await renderPermit(normal.config);
    expect(await approve(result)).toBe(true);
    expect(normal.state.batches).toEqual([]);
    expect(normal.state.approvals).toEqual([{ spender: PERMIT2_ADDRESS, value: maxUint256 }]);

    const zero = await usdtWith(BATCHES, 0n);
    expect(await approve(zero.result)).toBe(true);
    expect(zero.state.batches).toEqual([]);
    expect(zero.state.approvals).toEqual([{ spender: PERMIT2_ADDRESS, value: maxUint256 }]);
  });

  it.each([false, true])(
    "uses the mined USDT reset receipt despite a stale latest allowance, unlimited=%s",
    async (unlimited) => {
      const initial = AMOUNT - 1n;
      const { state, config } = permitChain(initial, {
        zeroFirst: true,
        chainId: mainnet.id,
        token: USDT,
      });
      // RPC reads lag while transaction validation sees the actual chain state.
      state.reportedAllowance = initial;
      const { result } = await renderPermit(
        config,
        permitParams({
          token: USDT,
          chainId: mainnet.id,
          pullAuthorization: permit2Pull(
            {
              name: "Permit2",
              chainId: mainnet.id,
              verifyingContract: PERMIT2_ADDRESS,
            },
            USDT,
          ),
        }),
      );
      await waitFor(() => expect(result.current.approval).toBe("required"));
      if (!unlimited) act(() => result.current.setUnlimitedApproval(false));

      expect(await approve(result)).toBe(true);
      expect(state.approvals).toEqual([
        { spender: PERMIT2_ADDRESS, value: 0n },
        { spender: PERMIT2_ADDRESS, value: unlimited ? maxUint256 : AMOUNT },
      ]);
      expect(state.allowance).toBe(unlimited ? maxUint256 : AMOUNT);
      expect(state.reportedAllowance).toBe(initial);
      expect(result.current.approval).toBe("required");
      expect(result.current.unlimitedApproval).toBe(unlimited);
    },
  );

  it("does not claim a USDT reset is required before its allowance is known", async () => {
    const { state, config } = permitChain(AMOUNT - 1n, {
      zeroFirst: true,
      chainId: mainnet.id,
      token: USDT,
    });
    const { promise, resolve: releaseRead } = Promise.withResolvers<void>();
    state.readGate = promise;
    const { result } = await renderPermit(
      config,
      permitParams({
        token: USDT,
        chainId: mainnet.id,
        pullAuthorization: permit2Pull(
          {
            name: "Permit2",
            chainId: mainnet.id,
            verifyingContract: PERMIT2_ADDRESS,
          },
          USDT,
        ),
      }),
    );
    expect(result.current.approval).toBe("unknown");
    expect(result.current.approvalMayNeedReset).toBe(false);

    await act(async () => {
      releaseRead();
    });
    await waitFor(() => expect(result.current.approval).toBe("required"));
    expect(result.current.approvalMayNeedReset).toBe(true);
    expect(state.approvals).toEqual([]);
  });
});
