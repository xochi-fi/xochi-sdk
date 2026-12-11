/**
 * Page for `src/walletConnectOption.browser.test.tsx`: the widget's real wallet
 * tree (`WalletProvider`, so the real wagmi config and RainbowKit modal) behind
 * one button that opens RainbowKit's connect modal.
 */
import "@rainbow-me/rainbowkit/styles.css";
import { useConnectModal } from "@rainbow-me/rainbowkit";
import { createRoot } from "react-dom/client";
import { WalletProvider } from "../components/WalletProvider.js";

function Open() {
  const { openConnectModal } = useConnectModal();
  return (
    <button type="button" disabled={!openConnectModal} onClick={() => openConnectModal?.()}>
      Open wallets
    </button>
  );
}

const root = document.getElementById("root");
if (root === null) throw new Error("no #root");
createRoot(root).render(
  <WalletProvider theme="light">
    <Open />
  </WalletProvider>,
);
