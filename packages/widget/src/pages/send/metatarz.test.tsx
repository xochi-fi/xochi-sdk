// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { CantonEscrowView } from "../trade/canton.js";
import publicDelivery from "../../test/fixtures/canton-mainnet-public-delivery.json";
import { afterEach, expect, it, vi } from "vitest";
import { CantonEscrowPanel } from "../../components/swap-flow/CantonEscrowPanel.js";
import { SendPanel } from "./SendPanel.js";
import { metatarzStandaloneUrl, type MetatarzNetwork } from "./metatarz.js";

const flag = vi.hoisted(() => ({ network: undefined as MetatarzNetwork | undefined }));
vi.mock("../../config.js", () => ({
  get METATARZ_NETWORK() {
    return flag.network;
  },
}));
vi.mock("./SendForm.js", () => ({
  SendForm: () => <p>Existing Send form</p>,
}));
vi.mock("./Receive.js", () => ({ Receive: () => null }));
const escrow = vi.hoisted(() => ({
  view: {} as CantonEscrowView,
}));
vi.mock("../../hooks/useCantonEscrow.js", () => ({
  useCantonEscrow: () => ({
    view: escrow.view,
    escrowAddress: null,
    refund: vi.fn(),
    refunding: false,
    refundTxHash: null,
    refundError: null,
    lockReadFailed: false,
  }),
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

// Unset (no `metatarz` setting), staging and production (`canton:mainnet`) alike.
it.each([undefined, "canton:testnet", "canton:mainnet"] as const)(
  "renders Send as the plain form with no Metatarz or receipt panel (metatarz %s)",
  (network) => {
    const wallet = { isMetatarzWallet: true, request: vi.fn(), on: vi.fn() };
    vi.stubGlobal("canton", wallet);
    flag.network = network;
    const { container } = render(
      <SendPanel
        active
        receive={false}
        onReceiveChange={vi.fn()}
        showQuote={false}
        quoteMount={null}
        onCloseQuote={vi.fn()}
        onQuote={vi.fn()}
      />,
    );
    expect(screen.getByText("Existing Send form")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Metatarz/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Public MainNet receipt" })).toBeNull();
    expect(container.querySelector(".send-metatarz")).toBeNull();
    expect(wallet.request).not.toHaveBeenCalled();
  },
);

const delivered: CantonEscrowView = {
  progress: "delivered",
  refundableAt: null,
  refundOpen: false,
  cantonUpdateId: publicDelivery.update_id,
};

function renderEscrow(view: CantonEscrowView, network: MetatarzNetwork | undefined) {
  flag.network = network;
  escrow.view = view;
  render(<CantonEscrowPanel fromChainId={8453} orderId="o" escrow={null} lockTxHash={null} />);
}

it.each([
  ["before delivery", { ...delivered, progress: "awaiting_delivery", cantonUpdateId: null }],
  ["with the setting off", delivered],
] as const)("offers no receipt check %s", (_, view) => {
  renderEscrow(view, view === delivered ? undefined : "canton:mainnet");
  expect(screen.queryByRole("button", { name: "Public MainNet receipt" })).toBeNull();
});

function openPublicReceipt() {
  renderEscrow(delivered, "canton:mainnet");
  fireEvent.click(screen.getByRole("button", { name: "Public MainNet receipt" }));
  const values = {
    "Update ID": publicDelivery.update_id,
    "Expected sender":
      "user_06Af0605::12207aebff402bab27d81f9dd90f7b4152eac113c3590de88d0613bc2fc5dcc8a3e9",
    "Expected recipient":
      "user_C9FCf6B2::1220c9db965444bfae7bea31ef155fec1e6730562324925dc6ebcaa095ba53e37cbd",
    "Expected CC amount": "13.2834594833",
  };
  for (const [label, value] of Object.entries(values)) {
    fireEvent.change(screen.getByRole("textbox", { name: label }), { target: { value } });
  }
}

it("checks a public receipt after a Canton delivery and detects a wrong amount", async () => {
  const fetchUpdate = vi.fn(async () => Response.json(publicDelivery));
  vi.stubGlobal("fetch", fetchUpdate);
  openPublicReceipt();
  expect(fetchUpdate).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Check receipt" }));
  await screen.findByText("Matching delivery on public MainNet Scan.");
  fireEvent.change(screen.getByRole("textbox", { name: "Expected CC amount" }), {
    target: { value: "13.2834594834" },
  });
  expect(screen.queryByText("Matching delivery on public MainNet Scan.")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Check receipt" }));
  await screen.findByText("Public MainNet Scan delivery does not match.");
});

it("drops an in-flight receipt after edits and distinguishes unavailable evidence", async () => {
  const delayed = Promise.withResolvers<Response>();
  const fetchUpdate = vi
    .fn<typeof fetch>()
    .mockReturnValueOnce(delayed.promise)
    .mockResolvedValueOnce(new Response("", { status: 503 }));
  vi.stubGlobal("fetch", fetchUpdate);
  openPublicReceipt();
  fireEvent.click(screen.getByRole("button", { name: "Check receipt" }));
  const signal = fetchUpdate.mock.calls[0][1]?.signal;
  fireEvent.change(screen.getByRole("textbox", { name: "Expected CC amount" }), {
    target: { value: "13.2834594834" },
  });
  expect(signal?.aborted).toBe(true);
  await act(async () => delayed.resolve(Response.json(publicDelivery)));
  expect(screen.queryByText("Matching delivery on public MainNet Scan.")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Check receipt" }));
  await screen.findByText("Public MainNet Scan evidence unavailable.");
});

it("keeps the embed's origin and path in the standalone link without forwarding embed parameters", () => {
  window.history.replaceState(null, "", "/embed?hostOrigin=https://host.example#draft");
  expect(metatarzStandaloneUrl()).toBe(`${window.location.origin}/embed?initialTab=send`);
  window.history.replaceState(null, "", "/");
});
