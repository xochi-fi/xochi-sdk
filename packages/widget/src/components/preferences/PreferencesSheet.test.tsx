// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PreferencesSheet } from "./PreferencesSheet.js";

afterEach(cleanup);

const FR = { country: "FR", locale: "en-US", currency: "EUR" } as const;

function open(onSave = vi.fn(), onClose = vi.fn()) {
  render(<PreferencesSheet value={FR} onSave={onSave} onClose={onClose} />);
  return { onSave, onClose, dialog: () => screen.getByRole("dialog") };
}

describe("PreferencesSheet", () => {
  it("shows the three rows and saves nothing until Save", () => {
    const { onSave, dialog } = open();
    expect(dialog()).toHaveProperty("ariaLabel", "Preferences");
    const rows = within(dialog())
      .getAllByRole("button")
      .map((b) => b.textContent);
    expect(rows).toEqual(["", "FRFrance", "English (US)", "€EUR - Euro", "Save"]);
    expect(onSave).not.toHaveBeenCalled();
  });

  it("lists likely countries first, then A-Z with a check on the current one", () => {
    open();
    fireEvent.click(screen.getByText("France"));
    expect(screen.getByRole("dialog")).toHaveProperty("ariaLabel", "Country");
    const current = [...document.querySelectorAll('[aria-current="true"]')];
    expect(current.map((b) => b.textContent)).toEqual(["FRFrance", "FRFrance"]);
    const first = screen.getAllByRole("listitem")[0];
    expect(first.textContent).toBe("FRFrance");
    expect(screen.getByLabelText("A")).toBeTruthy();
    expect(screen.queryByText("Iran")).toBeNull();
  });

  it("searches, picks, brings the country's currency and saves", () => {
    const { onSave, onClose } = open();
    fireEvent.click(screen.getByText("France"));
    fireEvent.change(screen.getByPlaceholderText("Search country"), {
      target: { value: "switz" },
    });
    expect(screen.getAllByRole("listitem").map((li) => li.textContent)).toEqual(["CHSwitzerland"]);
    fireEvent.click(screen.getByText("Switzerland"));
    expect(screen.getByText("CHF - Swiss Franc")).toBeTruthy();
    fireEvent.click(screen.getByText("Save"));
    expect(onSave).toHaveBeenCalledWith({ country: "CH", locale: "en-US", currency: "CHF" });
    expect(onClose).toHaveBeenCalled();
  });

  it("offers one Chinese choice and matches it in either script", () => {
    open();
    fireEvent.click(screen.getByText("English (US)"));
    expect(screen.getAllByText(/中文/)).toHaveLength(1);
    fireEvent.change(screen.getByPlaceholderText("Search language"), {
      target: { value: "繁體" },
    });
    expect(screen.getAllByRole("listitem").map((li) => li.textContent)).toEqual(["中文 (Chinese)"]);
  });

  it("lists only the currencies Xochi can show", () => {
    open();
    fireEvent.click(screen.getByText("EUR - Euro"));
    const labels = screen.getAllByRole("listitem").map((li) => li.textContent);
    expect(labels).toEqual(["€EUR - Euro", "$USD - US Dollar", "CHFCHF - Swiss Franc"]);
  });

  it("Escape steps back from a list, then closes", () => {
    const { onClose } = open();
    fireEvent.click(screen.getByText("English (US)"));
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(screen.getByRole("dialog")).toHaveProperty("ariaLabel", "Preferences");
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(onClose).toHaveBeenCalled();
  });
});
