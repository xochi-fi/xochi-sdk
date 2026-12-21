// @vitest-environment jsdom
import { afterEach, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { TxReceipt } from "./TxReceipt.js";

afterEach(cleanup);

it("links a transaction hash to Basescan, with the full hash for screen readers", () => {
  const hash = `0x${"ab".repeat(32)}`;
  render(<TxReceipt hash={hash} label="Purchase transaction" />);
  const link = screen.getByRole("link", { name: `${hash}, view on Basescan` });
  expect(link.getAttribute("href")).toBe(`https://basescan.org/tx/${hash}`);
  expect(link.getAttribute("rel")).toBe("noopener noreferrer");
});

it("renders nothing for anything that is not a transaction hash", () => {
  for (const hash of ["", "0x1234", `0x${"ab".repeat(31)}`, `${"ab".repeat(32)}`, "javascript:x"]) {
    const { container } = render(<TxReceipt hash={hash} label="Purchase transaction" />);
    expect(container.textContent).toBe("");
    cleanup();
  }
});
