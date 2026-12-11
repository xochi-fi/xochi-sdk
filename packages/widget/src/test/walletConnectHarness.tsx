/**
 * Page for `src/walletConnectOption.browser.test.tsx`: the widget's real wallet
 * tree (`WalletProvider`, so the real wagmi config and RainbowKit modal) behind
 * one button that opens RainbowKit's connect modal, the connected account, and
 * one button that asks the wallet to sign a message.
 */
import "@rainbow-me/rainbowkit/styles.css";
import { useState } from "react";
import { useConnectModal } from "@rainbow-me/rainbowkit";
import { createRoot } from "react-dom/client";
import { useAccount, useSignMessage } from "wagmi";
import { WalletProvider } from "../components/WalletProvider.js";

function Harness() {
  const { openConnectModal } = useConnectModal();
  const { address, status } = useAccount();
  const { signMessageAsync } = useSignMessage();
  const [signature, setSignature] = useState("");
  return (
    <>
      <button type="button" disabled={!openConnectModal} onClick={() => openConnectModal?.()}>
        Open wallets
      </button>
      <output data-testid="account">{status === "connected" ? address : status}</output>
      <button
        type="button"
        disabled={status !== "connected"}
        onClick={() => {
          signMessageAsync({ message: "xochi harness" }).then(setSignature, (error: unknown) =>
            setSignature(`error: ${String(error)}`),
          );
        }}
      >
        Sign message
      </button>
      <output data-testid="signature">{signature}</output>
    </>
  );
}

const root = document.getElementById("root");
if (root === null) throw new Error("no #root");
createRoot(root).render(
  <WalletProvider theme="light">
    <Harness />
  </WalletProvider>,
);
