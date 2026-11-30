// @vitest-environment jsdom
import { afterEach, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { InfoPopover } from "./InfoPopover.js";

afterEach(cleanup);

function setup() {
  render(
    <>
      <InfoPopover label="Buy disclosures">
        <p>Your name is tied to this wallet</p>
      </InfoPopover>
      <button type="button">Elsewhere</button>
    </>,
  );
  return screen.getByRole("button", { name: "Buy disclosures" });
}

it("opens on click or tap, not on hover, and names its dialog", () => {
  const button = setup();
  expect(button.getAttribute("aria-expanded")).toBe("false");
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.mouseEnter(button);
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.click(button);
  expect(button.getAttribute("aria-expanded")).toBe("true");
  const dialog = screen.getByRole("dialog", { name: "Buy disclosures" });
  expect(button.getAttribute("aria-controls")).toBe(dialog.id);
  expect(dialog.textContent).toBe("Your name is tied to this wallet");
  fireEvent.click(button);
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("closes on Escape and returns focus to its button", () => {
  const button = setup();
  fireEvent.click(button);
  screen.getByRole("button", { name: "Elsewhere" }).focus();
  fireEvent.keyDown(document, { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(button);
});

it("closes on a press outside, and stays open for a press inside", () => {
  const button = setup();
  fireEvent.click(button);
  fireEvent.pointerDown(screen.getByRole("dialog"));
  expect(screen.getByRole("dialog")).toBeTruthy();
  fireEvent.pointerDown(screen.getByRole("button", { name: "Elsewhere" }));
  expect(screen.queryByRole("dialog")).toBeNull();
});
