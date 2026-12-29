// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TIMEOUTS } from "../config.js";
import { clearRecentFailures, recordFailure } from "../lib/recentFailures.js";
import type { SwapFailureRef } from "../lib/swapFlowPhase.js";
import { BugReport } from "./BugReport.js";

const CODE = "ABCD1234";
const LOOK = expect.stringMatching(/^(classic|candidate-d)$/);
const widget = (name: string) => ({ screen: name, viewport: "regular", look: LOOK });

/** Records every report; `answer` gives the status of each. */
function stubReports(
  answer: (body: Record<string, unknown>) => number | Promise<number> = () => 201,
) {
  const sent: { url: string; body: Record<string, unknown> }[] = [];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    sent.push({ url: new URL(url, "https://widget.test").pathname, body });
    return new Response(null, { status: await answer(body) });
  });
  return sent;
}

const control = (at = 0) => screen.getAllByRole("button", { name: "Report a bug" })[at]!;
const popover = () => within(screen.getByRole("dialog", { name: "Report a bug" }));
const send = () => fireEvent.click(popover().getByRole("button", { name: /^Send/ }));
const write = (value: string) =>
  fireEvent.change(popover().getByRole("textbox"), { target: { value } });

const ref = (): SwapFailureRef =>
  ({
    intentId: "intent-1",
    quoteId: null,
    status: "failed",
    reason: "reverted",
    fromChainId: 8453,
    toChainId: 1,
    fromToken: "0x01",
    toToken: "0x02",
    fromAmount: "5",
    wallet: "0x1111111111111111111111111111111111111111",
    appVersion: "test",
    timestamp: "2026-01-01T00:00:00.000Z",
  }) as unknown as SwapFailureRef;

afterEach(() => {
  cleanup();
  clearRecentFailures();
  vi.unstubAllGlobals();
});

describe("BugReport: click 1 opens, click 2 sends", () => {
  it("sends nothing on mount, on opening or on Escape, which returns to the control", () => {
    const sent = stubReports();
    render(<BugReport screen="intent_failed" code={CODE} />);
    fireEvent.click(control());
    fireEvent.keyDown(popover().getByRole("radiogroup"), { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(control());
    expect(sent).toEqual([]);
  });

  it("closes on a press outside", () => {
    stubReports();
    render(<BugReport screen="intent_failed" />);
    fireEvent.click(control());
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("lists the failure on screen even when opened the moment it is drawn", async () => {
    const sent = stubReports();
    recordFailure({ screen: "quote_failed" });
    const host = document.body.appendChild(document.createElement("div"));
    // Outside act(), React runs passive effects after the draw, as in a browser.
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", false);
    const root = createRoot(host);
    try {
      const drawn = Promise.withResolvers<void>();
      const observer = new MutationObserver(() => {
        observer.disconnect();
        host.querySelector<HTMLElement>("[aria-haspopup]")!.click();
        drawn.resolve();
      });
      observer.observe(host, { childList: true });
      root.render(<BugReport screen="quote_failed" code={CODE} />);
      await drawn.promise;
      (await screen.findByRole("button", { name: "Send" })).click();
      expect(sent[0]!.body.support_code).toBe(CODE);
    } finally {
      root.unmount();
      host.remove();
    }
  });

  it("lists recent failures with a time, and sends the newest with its support code", async () => {
    const sent = stubReports();
    render(
      <>
        <BugReport screen="quote_failed" code={CODE} />
        <BugReport screen="activity" />
      </>,
    );
    fireEvent.click(control(1));
    const options = popover().getAllByRole<HTMLInputElement>("radio");
    expect(options.map((option) => option.parentElement?.textContent)).toEqual([
      expect.stringMatching(/^Quote failed.*(now|ago)$/i),
      "Feedback",
      "Other",
    ]);
    expect(options[0]!.checked).toBe(true);
    expect(popover().queryByText(/Shares this order/)).toBeNull();
    send();
    await screen.findByText("Sent");
    expect(sent).toEqual([
      {
        url: "/api/bug-reports",
        body: {
          submission_id: expect.any(String),
          widget: widget("quote_failed"),
          support_code: CODE,
        },
      },
    ]);
  });

  it("says an order report shares the order and wallet, and sends both", async () => {
    const sent = stubReports();
    render(
      <BugReport screen="activity" trigger="icon" order={{ label: "Swap failed", at: 1, ref }} />,
    );
    fireEvent.click(control());
    expect(popover().getByText("Shares this order and your wallet.")).toBeTruthy();
    fireEvent.click(popover().getByRole("radio", { name: "Feedback" }));
    expect(popover().queryByText("Shares this order and your wallet.")).toBeNull();
    fireEvent.click(popover().getByRole("radio", { name: /Swap failed/ }));
    send();
    await screen.findByText("Sent");
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      url: "/api/report",
      body: { intent_id: "intent-1", wallet: ref().wallet },
    });
  });

  it("opens a text field for Other, holds Send until it has text, and trims it", async () => {
    const sent = stubReports();
    render(<BugReport screen="swap" />);
    fireEvent.click(control());
    expect(popover().getByRole<HTMLInputElement>("radio", { name: "Other" }).checked).toBe(true);
    write(" \n ");
    expect(popover().getByRole<HTMLButtonElement>("button", { name: "Send" }).disabled).toBe(true);
    write("  Slow quote\n");
    send();
    await screen.findByText("Sent");
    expect(sent.map((report) => report.body)).toEqual([
      {
        submission_id: expect.any(String),
        widget: widget("swap"),
        kind: "bug",
        note: "Slow quote",
      },
    ]);
  });

  it("ignores a second tap while sending", async () => {
    const gate = Promise.withResolvers<number>();
    const sent = stubReports(() => gate.promise);
    render(<BugReport screen="intent_failed" />);
    fireEvent.click(control());
    const button = popover().getByRole("button", { name: "Send" });
    fireEvent.click(button);
    fireEvent.click(button);
    gate.resolve(201);
    await screen.findByText("Sent");
    expect(sent).toHaveLength(1);
  });

  it("says Not sent when it was not saved, and resends the same submission", async () => {
    let status = 503;
    const sent = stubReports(() => status);
    render(<BugReport screen="swap" />);
    fireEvent.click(control());
    write("Stuck");
    send();
    await popover().findByText("Not sent");
    expect(screen.queryByText("Sent")).toBeNull();
    status = 201;
    send();
    await screen.findByText("Sent");
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual(sent[0]);
  });

  it("says Not sent, and keeps the note, when the API refuses it", async () => {
    const sent = stubReports((body) => ("kind" in body || "note" in body ? 400 : 201));
    render(<BugReport screen="swap" />);
    fireEvent.click(control());
    write("Slow");
    send();
    await popover().findByText("Not sent");
    expect(sent).toHaveLength(1);
    expect(popover().getByRole<HTMLTextAreaElement>("textbox").value).toBe("Slow");
  });

  it("keeps the chosen option and its text when a failure arrives while the form is open", () => {
    stubReports();
    render(<BugReport screen="swap" />);
    fireEvent.click(control());
    write("The button did nothing");
    act(() => recordFailure({ screen: "quote_failed", code: "abc12345" }));
    expect(popover().getByRole<HTMLInputElement>("radio", { name: "Other" }).checked).toBe(true);
    expect(popover().getByRole<HTMLTextAreaElement>("textbox").value).toBe(
      "The button did nothing",
    );
    // The next opening lists it.
    fireEvent.click(control());
    fireEvent.click(control());
    expect(popover().getByRole<HTMLInputElement>("radio", { name: /Quote failed/ }).checked).toBe(
      true,
    );
  });

  it("brings the link back after Sent, for a second and separate report", async () => {
    vi.useFakeTimers();
    try {
      const sent = stubReports();
      render(<BugReport screen="activity" order={{ label: "Swap failed", at: 1, ref }} />);
      for (const _ of [1, 2]) {
        fireEvent.click(control());
        send();
        await act(() => vi.advanceTimersByTimeAsync(0));
        expect(screen.getByText("Sent")).toBeTruthy();
        await act(() => vi.advanceTimersByTimeAsync(TIMEOUTS.toastDuration));
      }
      const ids = sent.map(({ body }) => body.submission_id);
      expect(ids).toEqual([expect.any(String), expect.any(String)]);
      expect(ids[0]).not.toBe(ids[1]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("resends an unsaved order report under the same submission id", async () => {
    let status = 503;
    const sent = stubReports(() => status);
    render(<BugReport screen="activity" order={{ label: "Swap failed", at: 1, ref }} />);
    fireEvent.click(control());
    send();
    await popover().findByText("Not sent");
    status = 200;
    send();
    await screen.findByText("Sent");
    expect(sent[1]!.body.submission_id).toBe(sent[0]!.body.submission_id);
  });

  it("does not resend a plain report the Worker refuses", async () => {
    const sent = stubReports(() => 400);
    render(<BugReport screen="intent_failed" />);
    fireEvent.click(control());
    send();
    await popover().findByText("Not sent");
    expect(sent).toHaveLength(1);
  });
});
