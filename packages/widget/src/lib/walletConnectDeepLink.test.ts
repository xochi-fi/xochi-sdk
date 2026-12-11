// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import {
  WALLETCONNECT_DEEPLINK_CHOICE,
  forgetBareWalletConnectDeepLink,
} from "./walletConnectDeepLink.js";

const choice = (href: string, name: string) => JSON.stringify({ href, name });

describe("forgetBareWalletConnectDeepLink", () => {
  beforeEach(() => localStorage.clear());

  it("forgets the bare option's pairing URI, which redirects to a malformed one", () => {
    localStorage.setItem(
      WALLETCONNECT_DEEPLINK_CHOICE,
      choice(`wc:${"a".repeat(64)}@2`, "WalletConnect"),
    );
    expect(forgetBareWalletConnectDeepLink(localStorage)).toBe(true);
    expect(localStorage.getItem(WALLETCONNECT_DEEPLINK_CHOICE)).toBeNull();
  });

  it("forgets a named wallet's bare URI too (OKX on Android hands over wc:)", () => {
    localStorage.setItem(
      WALLETCONNECT_DEEPLINK_CHOICE,
      choice(`WC:${"b".repeat(64)}@2`, "OKX Wallet"),
    );
    expect(forgetBareWalletConnectDeepLink(localStorage)).toBe(true);
  });

  it("keeps a named wallet's app link, which the stepwise signing redirect needs", () => {
    for (const href of ["trust://wc", "uniswap://wc", "https://metamask.app.link/wc"]) {
      localStorage.setItem(WALLETCONNECT_DEEPLINK_CHOICE, choice(href, "Wallet"));
      expect(forgetBareWalletConnectDeepLink(localStorage)).toBe(false);
      expect(localStorage.getItem(WALLETCONNECT_DEEPLINK_CHOICE)).toBe(choice(href, "Wallet"));
    }
  });

  it("leaves nothing, a non-JSON record and missing storage alone", () => {
    expect(forgetBareWalletConnectDeepLink(localStorage)).toBe(false);
    localStorage.setItem(WALLETCONNECT_DEEPLINK_CHOICE, "not json");
    expect(forgetBareWalletConnectDeepLink(localStorage)).toBe(false);
    expect(localStorage.getItem(WALLETCONNECT_DEEPLINK_CHOICE)).toBe("not json");
    expect(forgetBareWalletConnectDeepLink(undefined)).toBe(false);
  });
});
