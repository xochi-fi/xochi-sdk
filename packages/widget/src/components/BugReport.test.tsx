// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { clearRecentFailures } from "../lib/recentFailures.js";
import { BugReport } from "./BugReport.js";

const CODE = "ABCD1234";

function stubReports(): unknown[] {
  const reports: unknown[] = [];
  vi.stubGlobal("fetch", (_url: string, init?: RequestInit) => {
    reports.push(JSON.parse(String(init?.body)));
    return Promise.resolve(new Response(null, { status: 201 }));
  });
  return reports;
}

const sheet = () => screen.getByRole("dialog", { name: "Report a bug" });

afterEach(() => {
  cleanup();
  clearRecentFailures();
  vi.unstubAllGlobals();
});

describe("BugReport (item 531)", () => {
  it("sends nothing on the first click: it opens the sheet, and Cancel sends nothing", () => {
    const reports = stubReports();
    render(<BugReport screen="swap" candidateD />);
    expect(screen.getByRole("button", { name: "Report a bug" }).textContent).toBe("Report a bug");
    expect(document.querySelector(".widget-report")?.textContent).toBe("Report a bug");
    fireEvent.click(screen.getByRole("button", { name: "Report a bug" }));
    expect(reports).toEqual([]);
    fireEvent.click(within(sheet()).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(reports).toEqual([]);
  });

  it("sends the chosen failure on Send, with its support code", async () => {
    const reports = stubReports();
    render(
      <>
        <BugReport screen="quote_failed" candidateD code={CODE} />
        <BugReport screen="activity" candidateD />
      </>,
    );
    fireEvent.click(screen.getAllByRole("button", { name: "Report a bug" })[1]!);
    const options = within(sheet()).getAllByRole("radio");
    expect(options.map((option) => option.parentElement?.textContent)).toEqual([
      `Quote failed · ${CODE}`,
      "Other",
    ]);
    expect((options[0] as HTMLInputElement).checked).toBe(true);
    fireEvent.click(within(sheet()).getByRole("button", { name: "Send" }));
    await screen.findByText("Report received.");
    expect(reports).toEqual([
      {
        submission_id: expect.any(String),
        widget: { screen: "quote_failed", viewport: "regular", look: "candidate-d" },
        support_code: CODE,
      },
    ]);
  });

  it("reports the screen itself when Other is chosen", async () => {
    const reports = stubReports();
    render(
      <>
        <BugReport screen="intent_failed" candidateD={false} />
        <BugReport screen="claims" candidateD={false} />
      </>,
    );
    fireEvent.click(screen.getAllByRole("button", { name: "Report a bug" })[1]!);
    fireEvent.click(within(sheet()).getByRole("radio", { name: "Other" }));
    fireEvent.click(within(sheet()).getByRole("button", { name: "Send" }));
    await screen.findByText("Report received.");
    expect(reports).toEqual([
      {
        submission_id: expect.any(String),
        widget: { screen: "claims", viewport: "regular", look: "classic" },
      },
    ]);
  });
});
