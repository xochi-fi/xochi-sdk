// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PREFERENCE_COUNTRIES } from "@xochi/widget-lib";
import { PreferencesSheet } from "./PreferencesSheet.js";

afterEach(cleanup);

const FR = { country: "FR", locale: "en-US", currency: "EUR" } as const;
const flagFor = (country: string) => `/flags/${country.toLowerCase()}.svg`;

function open(onSave = vi.fn(), onClose = vi.fn()) {
  render(<PreferencesSheet value={FR} onSave={onSave} onClose={onClose} flagFor={flagFor} />);
  return { onSave, onClose, dialog: () => screen.getByRole("dialog") };
}

const rowsOf = (dialog: HTMLElement) =>
  within(dialog)
    .getAllByRole("button")
    .map((b) => b.textContent);

describe("PreferencesSheet", () => {
  it("shows Country and Currency, no Language, and saves nothing until Save", () => {
    const { onSave, dialog } = open();
    expect(dialog()).toHaveProperty("ariaLabel", "Preferences");
    expect(rowsOf(dialog())).toEqual(["", "France", "€EUR - Euro", "Save"]);
    expect(within(dialog()).queryByText("Language")).toBeNull();
    expect(dialog().querySelector("img.prefs-flag")?.getAttribute("src")).toBe("/flags/fr.svg");
    expect(onSave).not.toHaveBeenCalled();
  });

  it("lists likely countries first, then A-Z with a check, every row with its flag", () => {
    open();
    fireEvent.click(screen.getByText("France"));
    expect(screen.getByRole("dialog")).toHaveProperty("ariaLabel", "Country");
    const current = [...document.querySelectorAll('[aria-current="true"]')];
    expect(current.map((b) => b.textContent)).toEqual(["France", "France"]);
    expect(screen.getAllByRole("listitem")[0].textContent).toBe("France");
    expect(screen.getByLabelText("A")).toBeTruthy();
    expect(screen.queryByText("Iran")).toBeNull();
    expect(screen.queryByText("Antarctica")).toBeNull();
    const options = [...document.querySelectorAll(".prefs-option")];
    // Five likely rows above the full A-Z list.
    expect(options).toHaveLength(PREFERENCE_COUNTRIES.length + 5);
    for (const option of options) {
      expect(option.querySelector("img.prefs-flag"), option.textContent ?? "").not.toBeNull();
    }
  });

  it("searches, keeps flags in the results, brings the country's currency and saves", () => {
    const { onSave, onClose } = open();
    fireEvent.click(screen.getByText("France"));
    fireEvent.change(screen.getByPlaceholderText("Search country"), {
      target: { value: "switz" },
    });
    const results = screen.getAllByRole("listitem");
    expect(results.map((li) => li.textContent)).toEqual(["Switzerland"]);
    expect(results[0].querySelector("img")?.getAttribute("src")).toBe("/flags/ch.svg");
    fireEvent.click(screen.getByText("Switzerland"));
    expect(screen.getByText("CHF - Swiss Franc")).toBeTruthy();
    fireEvent.click(screen.getByText("Save"));
    expect(onSave).toHaveBeenCalledWith({ country: "CH", locale: "en-US", currency: "CHF" });
    expect(onClose).toHaveBeenCalled();
  });

  it("lists only USD, EUR, GBP and CHF", () => {
    open();
    fireEvent.click(screen.getByText("EUR - Euro"));
    const labels = screen.getAllByRole("listitem").map((li) => li.textContent);
    expect(labels).toEqual([
      "€EUR - Euro",
      "$USD - US Dollar",
      "CHFCHF - Swiss Franc",
      "£GBP - British Pound",
    ]);
  });

  it("Escape steps back from a list, then closes", () => {
    const { onClose } = open();
    fireEvent.click(screen.getByText("EUR - Euro"));
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(screen.getByRole("dialog")).toHaveProperty("ariaLabel", "Preferences");
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(onClose).toHaveBeenCalled();
  });
});
