// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, it } from "vitest";

import { OracleReceipt, type ReceiptRenew } from "./OracleReceipt.js";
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
    txHash: TX,
    providerId: 1n,
    credentialType: 1,
    credentialRoot: `0x0c11${"0".repeat(56)}671e`,
  },
  providerNames: { "1": "Xochi test issuer" },
  unlocks: null,
  trustEconomicsLive: false,
  formatTime: (seconds) => `t${String(seconds)}`,
};

function Harness({
  change = {},
  renew = null,
}: {
  change?: Partial<ReceiptInput>;
  renew?: ReceiptRenew | null;
}) {
  const [expanded, setExpanded] = useState(false);
  return (
    <OracleReceipt
      view={receiptView({ ...input, ...change })}
      expanded={expanded}
      onToggle={() => setExpanded((open) => !open)}
      renew={renew}
    />
  );
}

it("is one collapsed line that expands into the card", () => {
  render(<Harness />);
  const line = screen.getByRole("button", { expanded: false });
  expect(line.textContent).toBe(
    "[ok]KYC basic (test) - Xochi test issuer - Base Sepolia23h 59m[v]",
  );
  expect(screen.queryByText("Proven")).toBeNull();

  fireEvent.click(line);
  expect(line.getAttribute("aria-expanded")).toBe("true");
  for (const term of ["Proven", "By", "On", "Public", "Private", "Expires", "Unlocks"]) {
    expect(screen.getByText(term).tagName).toBe("DT");
  }
  expect(screen.getByText("Xochi test issuer (provider 1)")).toBeTruthy();
  expect(screen.getByText("Nothing yet. Does not change fees or privacy.")).toBeTruthy();
  expect(screen.getByRole("meter", { name: "Time left" }).getAttribute("aria-valuenow")).toBe(
    "100",
  );

  fireEvent.click(line);
  expect(screen.queryByText("Proven")).toBeNull();
});

it("links the Oracle and the tx to the explorer in a new tab", () => {
  render(<Harness />);
  fireEvent.click(screen.getByRole("button"));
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
  fireEvent.click(screen.getByRole("button", { name: "Renew" }));
  expect(clicks).toEqual(["renew"]);
  expect(screen.getByText("new public tx; the old record stays")).toBeTruthy();
});

it("is a plain line with nothing to expand before the first proof", () => {
  render(<Harness change={{ status: { state: "none" } }} />);
  expect(screen.queryByRole("button")).toBeNull();
  expect(screen.getByText("No proof")).toBeTruthy();
});

it("renders nothing while the status is unknown", () => {
  const { container } = render(<Harness change={{ status: undefined }} />);
  expect(container.innerHTML).toBe("");
});
