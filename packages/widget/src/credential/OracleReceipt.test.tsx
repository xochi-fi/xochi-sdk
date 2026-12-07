// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, it } from "vitest";

import {
  ReceiptAnnouncer,
  ReceiptCardView,
  ReceiptLine,
  ReceiptRecordToggle,
  type ReceiptRenew,
} from "./OracleReceipt.js";
import { receiptView, type ReceiptInput } from "./receiptView.js";

afterEach(cleanup);

const ORACLE = "0xC07a6Cb873135474674c3eFb4769573583558386";
const TX = `0x6055${"0".repeat(56)}22f5` as const;
const RECORDED = 1_000_000;

const input: ReceiptInput = {
  status: {
    state: "valid",
    recordedAt: RECORDED,
    expiresAt: RECORDED + 86_400,
    publicInputsHash: `0x${"ab".repeat(32)}`,
    proofHash: `0x${"cd".repeat(32)}`,
    renewDue: false,
  },
  phase: "idle",
  phaseElapsedMs: 0,
  checkedAt: RECORDED + 60,
  network: "Base Sepolia",
  testnet: true,
  oracle: ORACLE,
  explorerUrl: "https://sepolia.basescan.org",
  record: {
    proofType: 4,
    txHash: TX,
    providerId: 1n,
    credentialType: 1,
    credentialRoot: `0x0c11${"0".repeat(56)}671e`,
  },
  recordError: false,
  providerNames: { "1": "Xochi test issuer" },
  unlocks: null,
  trustEconomicsLive: false,
  formatTime: (seconds) => `t${String(seconds)}`,
};

/** The panel's composition: the line, the record line under it, then the card. */
function Harness({
  change = {},
  renew = null,
  onRetry = () => undefined,
}: {
  change?: Partial<ReceiptInput>;
  renew?: ReceiptRenew | null;
  onRetry?: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const { line, card, record } = receiptView({ ...input, ...change });
  if (line === null) return null;
  return (
    <>
      <ReceiptLine line={line} />
      {record !== null && card !== null && (
        <ReceiptRecordToggle
          text={record}
          cardId="card"
          expanded={expanded}
          onToggle={() => setExpanded((open) => !open)}
        />
      )}
      {expanded && card !== null && (
        <ReceiptCardView card={card} id="card" tone={line.tone} renew={renew} onRetry={onRetry} />
      )}
    </>
  );
}

it("is one receipt line, and one record line under it that expands into the card", () => {
  const { container } = render(<Harness />);
  expect(container.querySelector(".credential-receipt-line")?.textContent).toBe(
    "[ok]KYC basic (test)\u00a0- Xochi test issuer23h 59m",
  );
  expect(
    screen.getByText("Oracle record: wallet and provider public, credential private."),
  ).toBeTruthy();
  const line = screen.getByRole("button", { name: /^what it reveals/, expanded: false });
  expect(line.textContent).toBe("what it revealsdetails");
  // WCAG 2.5.3: the name is the visible text (CSS shows one of the two), no aria-label.
  expect(line.hasAttribute("aria-label")).toBe(false);
  expect(screen.queryByText("Proven")).toBeNull();

  fireEvent.click(line);
  expect(line.getAttribute("aria-expanded")).toBe("true");
  const terms = Array.from(container.querySelectorAll("dt"), (dt) => dt.textContent);
  expect(terms).toEqual(["Proven", "By", "On", "Public", "Private", "Unlocks", "Expires"]);
  expect(screen.getByText("nothing yet; fees unchanged")).toBeTruthy();
  expect(screen.getByRole("meter", { name: "Time left" }).getAttribute("aria-valuenow")).toBe(
    "100",
  );

  fireEvent.click(line);
  expect(screen.queryByText("Proven")).toBeNull();
});

it("links the Oracle and the tx to the explorer in a new tab", () => {
  render(<Harness />);
  fireEvent.click(screen.getByRole("button", { name: /^what it reveals/ }));
  const tx = screen.getByRole("link", { name: "Transaction 0x6055..22f5 on the explorer" });
  expect(tx.getAttribute("href")).toBe(`https://sepolia.basescan.org/tx/${TX}`);
  expect(tx.getAttribute("rel")).toBe("noopener noreferrer");
  const oracle = screen.getByRole("link", { name: "Oracle 0xC07a..8386 on the explorer" });
  expect(oracle.getAttribute("href")).toBe(`https://sepolia.basescan.org/address/${ORACLE}`);
});

it("offers Renew inside the card while the proof is valid", () => {
  const clicks: string[] = [];
  render(
    <Harness renew={{ label: "Renew", disabled: false, onClick: () => clicks.push("renew") }} />,
  );
  fireEvent.click(screen.getByRole("button", { expanded: false }));
  fireEvent.click(
    screen.getByRole("button", {
      name: "Renew: sends a new public transaction; the old record stays",
    }),
  );
  expect(clicks).toEqual(["renew"]);
});

it("offers a retry when the tx could not be read", () => {
  const retries: string[] = [];
  render(
    <Harness change={{ record: null, recordError: true }} onRetry={() => retries.push("retry")} />,
  );
  fireEvent.click(screen.getByRole("button", { expanded: false }));
  fireEvent.click(screen.getByRole("button", { name: "retry" }));
  expect(retries).toEqual(["retry"]);
});

it("is a plain line with nothing to expand before the first proof", () => {
  render(<Harness change={{ status: { state: "none" } }} />);
  expect(screen.queryByRole("button")).toBeNull();
  expect(screen.getByText("No credential proof")).toBeTruthy();
});

it("announces each state change politely, not the ticking clock", () => {
  const announce = (change: Partial<ReceiptInput>) =>
    receiptView({ ...input, ...change }).line?.announce ?? "";
  const { rerender } = render(<ReceiptAnnouncer text={announce({ phase: "proving" })} />);
  const region = screen.getByRole("status");
  expect(region.getAttribute("aria-live")).toBe("polite");
  expect(region.textContent).toBe("Proving in your browser.");
  rerender(<ReceiptAnnouncer text={announce({ phase: "proving", phaseElapsedMs: 3_000 })} />);
  expect(region.textContent).toBe("Proving in your browser.");
  rerender(<ReceiptAnnouncer text={announce({ phase: "submitting" })} />);
  expect(region.textContent).toBe("Recording the proof on chain.");
  rerender(
    <ReceiptAnnouncer
      text={announce({
        status: {
          state: "expired",
          recordedAt: RECORDED,
          expiresAt: RECORDED + 86_400,
          publicInputsHash: `0x${"ab".repeat(32)}`,
          proofHash: `0x${"cd".repeat(32)}`,
        },
      })}
    />,
  );
  expect(region.textContent).toBe("Credential proof expired. The old record stays on chain.");
});
