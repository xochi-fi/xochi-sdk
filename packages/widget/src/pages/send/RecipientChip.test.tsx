// @vitest-environment jsdom

/**
 * RecipientChip draws the recipient's avatar when its name was just verified
 * against the address, over the jazzicon, and the jazzicon alone otherwise:
 * a stored Recent recipients entry reads nothing.
 * Mainnet answers replay name-avatars.json (scripts/record-avatar-fixtures.ts).
 */

import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, waitFor } from "@testing-library/react";
import { custom, type Hex } from "viem";
import { mainnet } from "viem/chains";
import { afterEach, describe, expect, it } from "vitest";
import { createConfig, WagmiProvider } from "wagmi";

import recorded from "../../test/fixtures/name-avatars.json";
import type { ResolvedRecipient } from "../../lib/recipient/index.js";
import { RecipientChip } from "./RecipientChip.js";

const VITALIK = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045";
// Someone else's avatar: ENS's metadata service only, never the record's own host.
const AVATAR = "https://metadata.ens.domains/mainnet/avatar/vitalik.eth";

function wrapper(calls: string[]) {
  // Unbatched, so each read meets its recorded call (the default batches into multicall).
  const config = createConfig({
    chains: [mainnet],
    batch: { multicall: false },
    transports: {
      [mainnet.id]: custom(
        {
          async request({ method, params }: { method: string; params: unknown }) {
            if (method !== "eth_call") throw new Error(`Unexpected RPC ${method}`);
            const [{ to, data }] = params as [{ to: string; data: Hex }];
            calls.push(to.toLowerCase());
            const answer = (recorded.rpc as Record<string, Hex>)[`${to.toLowerCase()}:${data}`];
            if (answer === undefined) throw new Error("No recorded answer");
            return answer;
          },
        },
        { retryCount: 0 },
      ),
    },
  });
  const queryClient = new QueryClient({ defaultOptions: { queries: { gcTime: 0 } } });
  return ({ children }: { children: ReactNode }) => (
    <WagmiProvider config={config}>
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    </WagmiProvider>
  );
}

afterEach(cleanup);

describe("RecipientChip", () => {
  it.each<ResolvedRecipient>([
    { kind: "ens", input: "vitalik.eth", name: "vitalik.eth", address: VITALIK },
    { kind: "address", input: VITALIK, name: "vitalik.eth", address: VITALIK },
  ])("shows a verified $kind name's avatar beside the name", async (recipient) => {
    const { container } = render(<RecipientChip recipient={recipient} />, {
      wrapper: wrapper([]),
    });
    expect(container.querySelector("strong")!.textContent).toBe("vitalik.eth");
    expect(container.querySelector("small")!.getAttribute("title")).toBe(VITALIK);
    expect(container.querySelector(".send-identicon svg.address-mark__jazzicon")).not.toBeNull();
    await waitFor(() =>
      expect(container.querySelector(".send-identicon img")?.getAttribute("src")).toBe(AVATAR),
    );
  });

  it.each<ResolvedRecipient>([
    { kind: "address", input: VITALIK, address: VITALIK },
    {
      kind: "ens",
      input: "pay.fkey.id",
      name: "pay.fkey.id",
      address: VITALIK,
      gatewayAddress: true,
    },
    {
      kind: "zkmoney",
      input: "alice",
      name: "alice.zk.money",
      shieldedAlias: "alice",
    },
  ])("draws only the jazzicon for $input, reading nothing", async (recipient) => {
    const calls: string[] = [];
    const { container } = render(<RecipientChip recipient={recipient} />, {
      wrapper: wrapper(calls),
    });
    expect(container.querySelector(".send-identicon svg.address-mark__jazzicon")).not.toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(container.querySelector(".send-identicon img")).toBeNull();
    expect(calls).toEqual([]);
  });

  it("reads nothing for a stored (Recent recipients) entry, even with a name", async () => {
    const calls: string[] = [];
    const recipient: ResolvedRecipient = {
      kind: "ens",
      input: "vitalik.eth",
      name: "vitalik.eth",
      address: VITALIK,
    };
    const { container } = render(<RecipientChip recipient={recipient} stored />, {
      wrapper: wrapper(calls),
    });
    expect(container.querySelector(".send-identicon svg.address-mark__jazzicon")).not.toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(container.querySelector(".send-identicon img")).toBeNull();
    expect(calls).toEqual([]);
  });
});
