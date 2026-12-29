// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { encodeAbiParameters, parseAbiParameters } from "viem";
import { QUOTE_DEBOUNCE_MS, SIMPLE_ACCOUNT_FACTORY } from "@xochi/client";
import { XOCHI_TYPES } from "@xochi/signer";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { STORAGE_KEYS } from "../../constants.js";
import { intentAPI } from "../../lib/intentAPI.js";
import vectors from "../../lib/reverse-stealth-vectors.json";
import { quoteWire } from "../../test/intentHarness.js";
import { candidateD, payLabel, settlementChosen, settlementOption } from "../../test/look.js";
import { WAIT, testBudget } from "../../test/waitBudget.js";
import { Trade } from "../Trade.js";
import { FULL_LOOK } from "./embedParams.js";
import { apiStub, renderTrade, TEST_ACCOUNT } from "./harness.js";

vi.setConfig({ testTimeout: testBudget({ renders: 1, waits: 5 }) });

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
  intentAPI.clearQuoteCache();
  window.history.replaceState({}, "", "/");
});

const tab = (name: RegExp) =>
  fireEvent.click(
    within(screen.getByRole("tablist", { name: "Widget sections" })).getByRole("tab", { name }),
  );
const pay = () => screen.getByLabelText<HTMLInputElement>(payLabel());

const boundAddress = "0x2222222222222222222222222222222222222222";

function payableQuote(r: Record<string, unknown>) {
  const tag = r.recipient_tag;
  const payout = tag
    ? "7990000000000000000"
    : r.from_amount === "20000000"
      ? "19900000"
      : "7990000";
  return quoteWire({
    to_amount: payout,
    min_to_amount: payout,
    recipient_tag: tag,
    recipient_address: tag ? boundAddress : undefined,
    claim_info:
      r.settlement_preference === "stealth"
        ? { factory_address: SIMPLE_ACCOUNT_FACTORY, salt: 0 }
        : undefined,
    eip712: {
      domain: { name: "Xochi", version: "3", chainId: r.from_chain_id },
      types: XOCHI_TYPES,
      primaryType: "XochiIntent",
      message: {
        wallet: r.wallet,
        fromChainId: r.from_chain_id,
        toChainId: r.to_chain_id,
        fromToken: r.from_token,
        toToken: r.to_token,
        fromAmount: r.from_amount,
        toAmount: payout,
        recipient: tag ? boundAddress : r.wallet,
        settlementPreference: r.settlement_preference,
        deadline: Math.floor(Date.now() / 1000) + 300,
      },
    },
  });
}

async function openSwap(toChain = 1) {
  window.history.replaceState({}, "", "/?toChain=" + toChain);
  const requests: Record<string, unknown>[] = [];
  vi.stubGlobal(
    "fetch",
    apiStub({
      "/api/intent/quote": {
        answer: (request) => {
          const body = request as Record<string, unknown>;
          requests.push(body);
          return payableQuote(body);
        },
      },
    }),
  );
  const { config } = await renderTrade(<Trade look={FULL_LOOK} />, {
    connected: true,
    walletChainId: 8453,
    tokenBalance: 125_430_000n,
  });
  return { requests, config };
}

async function visitTransfer(requests: Record<string, unknown>[]) {
  tab(/^Transfer/);
  const form = within(await screen.findByRole("form", { name: "Send" }, WAIT));
  fireEvent.change(form.getByLabelText("Amount"), { target: { value: "20" } });
  fireEvent.change(form.getByLabelText("To"), {
    target: {
      value: `st:eth:0x${vectors[0].spending_pub.slice(2)}${vectors[0].viewing_pub.slice(2)}`,
    },
  });
  const send = form.getByRole<HTMLButtonElement>("button", { name: "Send" });
  await waitFor(() => expect(send.disabled).toBe(false), WAIT);
  fireEvent.click(send);
  const card = within(await screen.findByRole("region", { name: "Send quote" }, WAIT));
  await waitFor(
    () =>
      expect(
        card.getByRole<HTMLButtonElement>("button", { name: "Send 20 USDC with Stealth" }).disabled,
      ).toBe(false),
    WAIT,
  );
  requests.length = 0;
  // Count additions even if the marker disappears in the same commit.
  let additions = 0;
  const count = (records: MutationRecord[]) => {
    additions += records.filter((record) => record.oldValue === null).length;
  };
  const observer = new MutationObserver(count);
  observer.observe(document.body, {
    subtree: true,
    attributeFilter: ["data-public-switch"],
    attributeOldValue: true,
  });
  try {
    await act(async () => {
      tab(/^(Trade|Swap)/);
    });
    count(observer.takeRecords());
    expect(additions).toBe(0);
  } finally {
    observer.disconnect();
  }
  expect(pay().value).toBe("");
  expect(document.querySelector("[data-public-switch]")).toBeNull();
}

it.each(["Stealth", "Public", "default"])("keeps %s after a Transfer quote", async (mode) => {
  localStorage.setItem(
    `${STORAGE_KEYS.stealthPrefix}${TEST_ACCOUNT.toLowerCase()}:8453`,
    JSON.stringify({
      chainId: 8453,
      spendingPubKey: vectors[1].spending_pub,
      viewingPubKey: vectors[1].viewing_pub,
    }),
  );
  const { requests } = await openSwap();
  if (mode !== "default") fireEvent.click(settlementOption(new RegExp("^" + mode)));
  await visitTransfer(requests);
  expect(settlementChosen(mode === "Public" ? /^Public/ : /^Stealth/)).toBe("true");
  if (mode === "default") fireEvent.click(screen.getByRole("button", { name: "Swap direction" }));
  const publicMode = mode === "Public" || (mode === "default" && candidateD());
  if (mode === "default" && !candidateD()) {
    expect(settlementChosen(/^Stealth/)).toBe("true");
    return;
  }
  fireEvent.change(pay(), { target: { value: "8" } });
  await waitFor(() => expect(requests.length).toBeGreaterThan(0), WAIT);
  expect(requests[0].settlement_preference).toBe(publicMode ? "public" : "stealth");
  if (publicMode) expect(requests[0].stealth_meta_address).toBeUndefined();
  else
    expect(requests[0].stealth_meta_address).toMatchObject({
      spending_pub_key: vectors[1].spending_pub,
    });
});

it("returns to Shielded without accepting a late old lookup or quoting before a fresh tag", async () => {
  const { config, requests } = await openSwap();
  const client = config.getClient({ chainId: 1 });
  const request = client.request;
  const old = Promise.withResolvers<void>();
  const started = vi.fn();
  const result = encodeAbiParameters(parseAbiParameters("bytes, address"), [
    encodeAbiParameters(parseAbiParameters("address"), [boundAddress]),
    boundAddress,
  ]);
  vi.spyOn(client, "request").mockImplementation((args, options) => {
    const { method, params } = args as { method: string; params?: [{ to?: string }] };
    if (
      method === "eth_call" &&
      params?.[0]?.to?.toLowerCase() === "0x64969fb44091a7e5fa1213d30d7a7e8488edf693"
    ) {
      started();
      return old.promise.then(() => result);
    }
    return request(args, options);
  });
  const tag = () => screen.getByLabelText<HTMLInputElement>("zk.money @tag or link");
  fireEvent.click(settlementOption(/^Shielded/));
  fireEvent.change(tag(), { target: { value: "@earlier" } });
  await waitFor(() => expect(started).toHaveBeenCalled(), WAIT);
  await visitTransfer(requests);
  expect(settlementChosen(/^Shielded/)).toBe("true");
  expect(tag().value).toBe("");
  fireEvent.change(pay(), { target: { value: "8" } });
  await act(async () => {
    old.resolve();
    await new Promise((resolve) => setTimeout(resolve, QUOTE_DEBOUNCE_MS * 2));
  });
  expect(tag().value).toBe("");
  expect(requests).toEqual([]);
  fireEvent.change(tag(), { target: { value: "@fresh-tag" } });
  await waitFor(() => expect(requests.length).toBeGreaterThan(0), WAIT);
  expect(requests.map((body) => body.recipient_tag)).toEqual(["fresh-tag"]);
  expect(requests[0].recipient_address).toBeUndefined();
});

it("restores a Public default without highlighting the change from Transfer's Stealth", async () => {
  const { requests } = await openSwap(42161);
  expect(settlementChosen(/^Public/)).toBe("true");
  await visitTransfer(requests);
  expect(settlementChosen(/^Public/)).toBe("true");
});
