// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Address } from "viem";
import type { StealthRegistration } from "../../lib/recipient/index.js";
import vectors from "../../lib/reverse-stealth-vectors.json";
import { Receive } from "./Receive.js";

const mocks = vi.hoisted(() => ({
  account: {
    address: "0x1111111111111111111111111111111111111111" as Address,
    chainId: 8453,
    status: "connected",
    connector: { uid: "fixture" } as { uid: string; id?: string; mobileMetaMask?: () => boolean },
  },
  meta: "",
  liveAuthority: true,
  keysReady: true,
  loading: false,
  read: vi.fn(),
  send: vi.fn(),
  initialize: vi.fn(),
  config: {},
  deps: { clientFor: () => ({}) },
}));

vi.mock("../../wagmi.js", () => ({ HOST_WALLET_ID: "xochiHost" }));
vi.mock("wagmi", () => ({
  useAccount: () => mocks.account,
  useConfig: () => mocks.config,
}));
vi.mock("@wagmi/core", () => ({
  getAccount: () => mocks.account,
  sendTransaction: mocks.send,
  waitForTransactionReceipt: vi.fn(),
}));
vi.mock("./useSendRecipient.js", () => ({ useRecipientDeps: () => mocks.deps }));
vi.mock("../../hooks/useStealth.js", () => ({
  useStealth: () => ({
    encodedMetaAddress: mocks.meta,
    keysReady: mocks.keysReady,
    keyStatus: mocks.keysReady ? "unlocked" : "locked",
    isLoading: mocks.loading,
    initializeKeys: mocks.initialize,
    getLegacyPublicationAddress: () => (mocks.liveAuthority ? mocks.meta : null),
  }),
}));
vi.mock("../../lib/recipient/index.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/recipient/index.js")>()),
  readStealthRegistration: mocks.read,
}));

const [META, OTHER_META] = vectors
  .slice(0, 2)
  .map(
    ({ spending_pub, viewing_pub }) => `st:eth:0x${spending_pub.slice(2)}${viewing_pub.slice(2)}`,
  );
const OFF = { status: "not_published" } as const;

function published(metaAddress: string, chainId = 1): StealthRegistration {
  return { status: "published", entry: { chainId, metaAddress } };
}

function deferredRead() {
  let finish!: (value: StealthRegistration) => void;
  mocks.read.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  return finish;
}

const publication = () => screen.queryByRole("button", { name: "Publish wallet lookup" });

beforeEach(() => {
  mocks.account.address = "0x1111111111111111111111111111111111111111";
  mocks.account.chainId = 8453;
  mocks.account.status = "connected";
  mocks.account.connector = { uid: "fixture" };
  mocks.meta = META;
  mocks.liveAuthority = true;
  mocks.keysReady = true;
  mocks.loading = false;
  mocks.initialize.mockReset();
  mocks.read.mockReset();
  mocks.send.mockReset();
});
afterEach(cleanup);

describe("Receive setup", () => {
  it("offers unlock when an existing identity has no cached address on this chain", () => {
    mocks.meta = "";
    mocks.keysReady = false;
    render(<Receive />);
    expect(screen.getByRole("button", { name: "Unlock Stealth" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Set up Stealth" })).toBeNull();
    expect(mocks.initialize).not.toHaveBeenCalled();
  });

  it.each(["account", "connector", "disconnect"])(
    "drops the pending hint on %s change",
    async (change) => {
      const reply = Promise.withResolvers<boolean>();
      mocks.initialize.mockReturnValue(reply.promise);
      mocks.meta = "";
      mocks.account.connector = { uid: "first", id: "xochiHost", mobileMetaMask: () => true };
      const { rerender } = render(<Receive />);
      fireEvent.click(screen.getByRole("button", { name: "Set up Stealth" }));
      mocks.loading = true;
      rerender(<Receive />);
      const message = "Open MetaMask to review the request.";
      expect(screen.getByText(message).getAttribute("role")).toBe("status");
      if (change === "account")
        mocks.account.address = "0x2222222222222222222222222222222222222222";
      if (change === "connector") mocks.account.connector = { uid: "other" };
      if (change === "disconnect") mocks.account.status = "disconnected";
      rerender(<Receive />);
      expect(screen.queryByText(message)).toBeNull();
      await act(async () => reply.resolve(false));
      expect(mocks.initialize).toHaveBeenCalledOnce();
    },
  );
});

describe("Receive wallet lookup", () => {
  it.each([
    [OFF, "Wallet lookup off on checked networks", true],
    [published(META), "Wallet lookup on · Ethereum", false],
    [published(OTHER_META), "Stealth payments go to another wallet", false],
    [published(OTHER_META, 8453), "Stealth payments go to another wallet", false],
    [{ status: "unknown" }, "Wallet lookup status unavailable", false],
  ])("reports verified status %j", async (result, label, publish) => {
    mocks.read.mockResolvedValue(result);
    render(<Receive />);
    await screen.findByText(label);
    expect(!!publication()).toBe(publish);
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it.each(["wallet", "chain", "keys", "connector"] as const)(
    "replaces the pending lookup when the %s changes",
    async (change) => {
      const finish = deferredRead();
      mocks.read.mockResolvedValue({ status: "unknown" });
      const { rerender } = render(<Receive />);
      if (change === "wallet") mocks.account.address = "0x2222222222222222222222222222222222222222";
      if (change === "chain") mocks.account.chainId = 1;
      if (change === "keys") mocks.meta = OTHER_META;
      if (change === "connector") mocks.account.connector = { uid: "other" };
      rerender(<Receive />);
      await screen.findByText("Wallet lookup status unavailable");
      await act(async () => finish(published(META)));
      expect(screen.queryByText("Wallet lookup on · Ethereum")).toBeNull();
      expect(publication()).toBeNull();
    },
  );

  it("drops the Claims review intent when the wallet changes", async () => {
    mocks.read.mockResolvedValue(OFF);
    const { rerender } = render(<Receive reviewRequested />);
    await screen.findByRole("region", { name: "Publish wallet lookup?" });
    mocks.account.address = "0x2222222222222222222222222222222222222222";
    rerender(<Receive reviewRequested />);
    await screen.findByRole("button", { name: "Publish wallet lookup" });
    expect(screen.queryByRole("button", { name: "Confirm in wallet" })).toBeNull();
  });

  it("ignores an approval check that completes after a wallet switch", async () => {
    mocks.read.mockResolvedValue(OFF);
    const { rerender } = render(<Receive />);
    fireEvent.click(await screen.findByRole("button", { name: "Publish wallet lookup" }));
    const finish = deferredRead();
    fireEvent.click(screen.getByRole("button", { name: "Confirm in wallet" }));
    mocks.account.address = "0x2222222222222222222222222222222222222222";
    rerender(<Receive />);
    await act(async () => finish(OFF));
    expect(mocks.send).not.toHaveBeenCalled();
    await screen.findByRole("button", { name: "Publish wallet lookup" });
  });

  it("requires unlocking before a locked legacy address can be published", async () => {
    mocks.keysReady = false;
    mocks.read.mockResolvedValue(OFF);
    render(<Receive />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Unlock Stealth to publish wallet lookup" }),
    );
    expect(mocks.initialize).toHaveBeenCalled();
    expect(publication()).toBeNull();
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it("refuses a stale local authority after the final registry read without a rerender", async () => {
    mocks.read.mockResolvedValue(OFF);
    render(<Receive />);
    fireEvent.click(await screen.findByRole("button", { name: "Publish wallet lookup" }));
    const finish = deferredRead();
    fireEvent.click(screen.getByRole("button", { name: "Confirm in wallet" }));
    expect((screen.getByRole("button", { name: "Back" }) as HTMLButtonElement).disabled).toBe(true);
    mocks.liveAuthority = false;
    await act(async () => finish(OFF));
    expect(mocks.send).not.toHaveBeenCalled();
    const back = screen.getByRole<HTMLButtonElement>("button", { name: "Back" });
    expect(back.disabled).toBe(false);
    fireEvent.click(back);
    expect(screen.queryByRole("region", { name: "Publish wallet lookup?" })).toBeNull();
    fireEvent.click(await screen.findByRole("button", { name: "Publish wallet lookup" }));
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: "Confirm in wallet" }).disabled,
    ).toBe(false);
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it("requires a fresh review when the registry entry changes before confirmation", async () => {
    mocks.read.mockResolvedValueOnce(OFF).mockResolvedValueOnce(published(OTHER_META));
    render(<Receive />);
    fireEvent.click(await screen.findByRole("button", { name: "Publish wallet lookup" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm in wallet" }));
    await screen.findByText("Stealth payments go to another wallet");
    expect(mocks.send).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Confirm in wallet" })).toBeNull();
  });
});
