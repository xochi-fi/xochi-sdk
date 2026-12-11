/**
 * Page for `src/walletConnectOption.browser.test.tsx`: the widget's real wallet
 * tree (`WalletProvider`, so the real wagmi config and RainbowKit modal) behind
 * one button. By default it opens RainbowKit's connect modal (classic); at
 * `#candidate-d` it opens Candidate D's own picker (`CandidateDWalletPicker`)
 * under the Candidate D stylesheet.
 */
import "@rainbow-me/rainbowkit/styles.css";
import "../index.css";
import { useState } from "react";
import { useConnectModal } from "@rainbow-me/rainbowkit";
import { createRoot } from "react-dom/client";
import { WalletProvider } from "../components/WalletProvider.js";
import { CandidateDWalletPicker } from "../pages/trade/CandidateDWalletPicker.js";

const candidateD = window.location.hash === "#candidate-d";

function OpenClassic() {
  const { openConnectModal } = useConnectModal();
  return (
    <button type="button" disabled={!openConnectModal} onClick={() => openConnectModal?.()}>
      Open wallets
    </button>
  );
}

function OpenCandidateD() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Open wallets
      </button>
      <CandidateDWalletPicker open={open} onClose={() => setOpen(false)} />
    </>
  );
}

if (candidateD) document.documentElement.dataset.look = "candidate-d";
const root = document.getElementById("root");
if (root === null) throw new Error("no #root");
createRoot(root).render(
  <WalletProvider theme="light">
    {candidateD ? <OpenCandidateD /> : <OpenClassic />}
  </WalletProvider>,
);
