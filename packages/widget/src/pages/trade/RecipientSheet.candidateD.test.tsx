// @vitest-environment jsdom

/**
 * Candidate D's recipient sub-page (`RecipientSheet` with `look:
 * "candidate-d"`) on its own, with a chain that answers: Done turns on only
 * for a checked recipient and hands exactly that recipient to `onSelect`.
 *   - Stealth: a pasted stealth-meta-address checks without any chain read.
 *   - Public: a pasted 0x address reads the ERC-6538 registry (empty here, so
 *     no stealth keys) and the reverse name (a revert here, which leaves the
 *     address unnamed, as `resolveRecipient` documents).
 * Plain recording closures, no mocks.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createConfig, custom, WagmiProvider } from "wagmi";
import { mainnet } from "wagmi/chains";
import { getAddress } from "viem";
import type { ResolvedRecipient } from "../../lib/recipient/index.js";
import type { SettlementType } from "../../types/index.js";
import { RecipientSheet } from "./RecipientSheet.js";
import { WAIT } from "../../test/waitBudget.js";

afterEach(cleanup);
vi.setConfig({ testTimeout: 20_000 });

const META_BYTES =
  "0x0378e5ded02b8d6dd3613cce1ae68138aeab4bb41da113e01fc92c5b6a735e7a6102b41dfecfb89ce7052c0feb6077aab98e5242d98ae1449ac33a39003647e2deef";
const META = `st:eth:${META_BYTES}`;
const ADDRESS = getAddress("0x00000000000000000000000000000000000000aa");
const REGISTRY = "0x6538e6bf4b0ebd30a8ea093027ac2422ce5d6538";
/** ABI-encoded empty `bytes`: no stealth keys registered. */
const EMPTY_BYTES = `0x${"20".padStart(64, "0")}${"0".repeat(64)}`;
/** ABI-encoded `0xdead`: registered, and no meta-address. */
const UNREADABLE = `0x${"20".padStart(64, "0")}${"2".padStart(64, "0")}${"dead".padEnd(64, "0")}`;

/** A mainnet that answers the registry and reverts the reverse-name call. */
function chain(calls: string[], registration = EMPTY_BYTES) {
  return createConfig({
    chains: [mainnet],
    // One eth_call per read (no Multicall3 batching), so each is answered on
    // its own.
    batch: { multicall: false },
    transports: {
      [mainnet.id]: custom({
        async request({ method, params }: { method: string; params?: unknown }) {
          if (method === "eth_chainId") return "0x1";
          if (method === "eth_call") {
            const [call] = params as [{ to?: string }];
            const to = call.to?.toLowerCase() ?? "";
            calls.push(to === REGISTRY ? "registry" : "reverse");
            if (to === REGISTRY) return registration;
            throw Object.assign(new Error("execution reverted"), { code: 3, data: "0x" });
          }
          throw new Error(`unexpected ${method}`);
        },
      }),
    },
  });
}

function sheet(mode: SettlementType, calls: string[] = [], registration?: string) {
  const picks: (ResolvedRecipient | null)[] = [];
  let closed = 0;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  render(
    <WagmiProvider config={chain(calls, registration)}>
      <QueryClientProvider client={client}>
        <RecipientSheet
          selected={null}
          mode={mode}
          look="candidate-d"
          onSelect={(recipient) => picks.push(recipient)}
          onClose={() => {
            closed += 1;
          }}
        />
      </QueryClientProvider>
    </WagmiProvider>,
  );
  return { picks, closed: () => closed };
}

const page = (): HTMLElement => screen.getByRole("dialog", { name: "Recipient, To" });
const done = (): HTMLButtonElement =>
  within(page()).getByRole("button", { name: "Done" }) as HTMLButtonElement;

describe("Candidate D recipient sub-page", () => {
  it.each([
    ["public", "Name or address", /Address, ENS, \.wei or \.gwei/],
    // Stealth has no hint line (item 527): the placeholder says what to paste.
    ["stealth", "Stealth address or name", /^$/],
    ["shielded", "zk.money @tag or profile link", /@tag or zk\.money\/@tag/],
  ] as const)(
    "describes supported %s recipients under the focused field",
    (mode, name, description) => {
      sheet(mode);
      const field = within(page()).getByRole("textbox", { name, description });
      expect(document.activeElement).toBe(field);
      expect(done().disabled).toBe(true);
    },
  );

  it("takes a checked stealth-meta-address on Done", async () => {
    const { picks, closed } = sheet("stealth");
    const field = within(page()).getByLabelText("Stealth address or name");
    expect(done().disabled).toBe(true);
    fireEvent.change(field, { target: { value: META } });
    await waitFor(() => expect(done().disabled).toBe(false), { timeout: 3000 });
    fireEvent.click(done());
    expect(picks).toEqual([{ kind: "stealth_meta", input: META, stealthMetaAddress: META }]);
    expect(closed()).toBe(1);
  });

  it("takes a checked public address on Done, read against the registry", async () => {
    const calls: string[] = [];
    const { picks } = sheet("public", calls);
    fireEvent.change(within(page()).getByLabelText("Name or address"), {
      target: { value: ADDRESS.toLowerCase() },
    });
    await waitFor(() => expect(done().disabled).toBe(false), { timeout: 5000 });
    expect(calls).toContain("registry");
    fireEvent.click(done());
    expect(picks).toEqual([{ kind: "address", input: ADDRESS, address: ADDRESS }]);
  });

  it.each([
    ["public", "Name or address"],
    ["stealth", "Stealth address or name"],
  ] as const)("refuses an unreadable Stealth registration on %s", async (mode, name) => {
    const { picks } = sheet(mode, [], UNREADABLE);
    fireEvent.change(within(page()).getByLabelText(name), {
      target: { value: ADDRESS.toLowerCase() },
    });
    const refusal = await within(page()).findByText("Can't pay this address.", {}, WAIT);
    // The line names nobody, so the address stands beside it.
    expect(within(page()).getByText("0x00000000…000000AA")).toBeTruthy();
    expect(refusal.textContent).not.toMatch(/can't receive Stealth/);
    expect(done().disabled).toBe(true);
    fireEvent.submit(done().form!);
    expect(picks).toEqual([]);
  });

  it("keeps Done off for a recipient the mode can't pay", async () => {
    // A plain address has no stealth keys (the registry is empty), so Stealth
    // can't pay it: Done stays off and the reason is given.
    sheet("stealth");
    fireEvent.change(within(page()).getByLabelText("Stealth address or name"), {
      target: { value: ADDRESS.toLowerCase() },
    });
    await waitFor(
      () =>
        expect(within(page()).getByRole("status").textContent).toMatch(/can't receive Stealth yet/),
      { timeout: 5000 },
    );
    expect(done().disabled).toBe(true);
    // The line names the address once: no chip repeating it beside the reason.
    const status = within(page()).getByRole("status").textContent ?? "";
    expect(status).toBe("0x00000000…000000AA can't receive Stealth yet");
  });

  it("reads a bare word as a zk.money tag only on Shielded", async () => {
    const looked: string[] = [];
    const fieldName = {
      public: "Name or address",
      stealth: "Stealth address or name",
      shielded: "zk.money @tag or profile link",
    } as const;
    for (const mode of ["public", "stealth", "shielded"] as const) {
      const calls: string[] = [];
      sheet(mode, calls);
      const field = within(page()).getByLabelText(fieldName[mode]);
      if (mode === "shielded") expect(field.getAttribute("placeholder")).toBe("zk.money tag");
      fireEvent.change(field, { target: { value: "memory-rocky" } });
      if (mode === "shielded") {
        // The tag goes to zk.money's resolver (recorded by the chain as a
        // non-registry eth_call).
        await waitFor(() => expect(calls.length).toBeGreaterThan(0), { timeout: 5000 });
        looked.push(mode);
      } else {
        await waitFor(
          () =>
            expect(within(page()).getByRole("status").textContent).toBe(
              "Enter a recipient name or address.",
            ),
          { timeout: 5000 },
        );
        expect(calls).toEqual([]);
      }
      expect(done().disabled).toBe(true);
      cleanup();
    }
    expect(looked).toEqual(["shielded"]);
  });
});
