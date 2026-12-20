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

  it("sends the kind and trimmed note only on Send, and leaves out what was not given", async () => {
    const reports = stubReports();
    render(<BugReport screen="swap" candidateD />);
    fireEvent.click(screen.getByRole("button", { name: "Report a bug" }));
    const note = within(sheet()).getByRole("textbox", { name: "Note" });
    expect(note.getAttribute("placeholder")).toBe("Optional note");
    expect(note.getAttribute("maxlength")).toBe("2000");
    const kinds = within(sheet()).getByRole("group", { name: "Kind" });
    const feedback = within(kinds).getByRole("button", { name: "Feedback" });
    expect(
      within(kinds)
        .getAllByRole("button")
        .map((b) => [b.textContent, b.getAttribute("aria-pressed")]),
    ).toEqual([
      ["Bug", "false"],
      ["Feedback", "false"],
    ]);
    fireEvent.click(feedback);
    expect(feedback.getAttribute("aria-pressed")).toBe("true");
    fireEvent.change(note, { target: { value: "  Slow quote\n" } });
    expect(reports).toEqual([]);
    fireEvent.click(within(sheet()).getByRole("button", { name: "Send" }));
    await screen.findByText("Report received.");
    expect(reports).toEqual([
      {
        submission_id: expect.any(String),
        widget: { screen: "swap", viewport: "regular", look: "candidate-d" },
        kind: "feedback",
        note: "Slow quote",
      },
    ]);
  });

  it("omits a blank note and an unpressed kind, and a second press clears the kind", async () => {
    const reports = stubReports();
    render(<BugReport screen="swap" candidateD />);
    fireEvent.click(screen.getByRole("button", { name: "Report a bug" }));
    const bug = within(sheet()).getByRole("button", { name: "Bug" });
    fireEvent.click(bug);
    fireEvent.click(bug);
    expect(bug.getAttribute("aria-pressed")).toBe("false");
    fireEvent.change(within(sheet()).getByRole("textbox", { name: "Note" }), {
      target: { value: " \n " },
    });
    fireEvent.click(within(sheet()).getByRole("button", { name: "Send" }));
    await screen.findByText("Report received.");
    expect(reports).toEqual([
      {
        submission_id: expect.any(String),
        widget: { screen: "swap", viewport: "regular", look: "candidate-d" },
      },
    ]);
  });

  it("retries the same report, note included, without opening the sheet again", async () => {
    const bodies: string[] = [];
    let status = 503;
    vi.stubGlobal("fetch", (_url: string, init?: RequestInit) => {
      bodies.push(String(init?.body));
      return Promise.resolve(new Response(null, { status }));
    });
    render(<BugReport screen="swap" candidateD />);
    fireEvent.click(screen.getByRole("button", { name: "Report a bug" }));
    fireEvent.click(within(sheet()).getByRole("button", { name: "Bug" }));
    fireEvent.change(within(sheet()).getByRole("textbox", { name: "Note" }), {
      target: { value: "Stuck" },
    });
    fireEvent.click(within(sheet()).getByRole("button", { name: "Send" }));
    await screen.findByText("Couldn’t confirm receipt.");
    status = 201;
    fireEvent.click(screen.getByRole("button", { name: "Retry report" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    await screen.findByText("Report received.");
    expect(bodies).toHaveLength(2);
    expect(bodies[1]).toBe(bodies[0]);
    expect(JSON.parse(bodies[0]!)).toMatchObject({ kind: "bug", note: "Stuck" });
  });

  it("sends the report without kind and note, once, when an older Worker refuses them", async () => {
    const bodies: Record<string, unknown>[] = [];
    vi.stubGlobal("fetch", (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      bodies.push(body);
      const extra = "kind" in body || "note" in body;
      return Promise.resolve(new Response(null, { status: extra ? 400 : 201 }));
    });
    render(<BugReport screen="swap" candidateD />);
    fireEvent.click(screen.getByRole("button", { name: "Report a bug" }));
    fireEvent.click(within(sheet()).getByRole("button", { name: "Feedback" }));
    fireEvent.change(within(sheet()).getByRole("textbox", { name: "Note" }), {
      target: { value: "Slow" },
    });
    fireEvent.click(within(sheet()).getByRole("button", { name: "Send" }));
    await screen.findByText("Report received.");
    expect(bodies).toHaveLength(2);
    expect(bodies[0]).toMatchObject({ kind: "feedback", note: "Slow" });
    expect(bodies[1]).toEqual({
      submission_id: expect.any(String),
      widget: { screen: "swap", viewport: "regular", look: "candidate-d" },
    });
    expect(bodies[1]?.submission_id).not.toBe(bodies[0]?.submission_id);
  });

  it("does not resend a plain report the Worker refuses", async () => {
    let calls = 0;
    vi.stubGlobal("fetch", () => {
      calls += 1;
      return Promise.resolve(new Response(null, { status: 400 }));
    });
    render(<BugReport screen="swap" candidateD />);
    fireEvent.click(screen.getByRole("button", { name: "Report a bug" }));
    fireEvent.click(within(sheet()).getByRole("button", { name: "Send" }));
    await screen.findByText("Couldn’t confirm receipt.");
    expect(calls).toBe(1);
  });
});
