// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render } from "@testing-library/react";
import recorded from "../test/fixtures/jazzicon-metamask.json";
import { act } from "react";
import { AddressMark, AVATAR_LOAD_TIMEOUT_MS } from "./AddressMark.js";

const VITALIK = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045";
const SOURCES = [
  "https://euc.li/vitalik.eth",
  "https://metadata.ens.domains/mainnet/avatar/vitalik.eth",
];

let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  warn.mockRestore();
});

function mark(container: HTMLElement): HTMLElement {
  return container.querySelector<HTMLElement>(".wallet-overview__account-mark")!;
}

describe("AddressMark", () => {
  it("draws the account's MetaMask jazzicon, decorative only", () => {
    const { container } = render(
      <AddressMark value={VITALIK} className="wallet-overview__account-mark" shape="square" />,
    );
    const element = mark(container);
    expect(element.getAttribute("aria-hidden")).toBe("true");
    expect(element.className).toBe(
      "address-mark address-mark--square wallet-overview__account-mark",
    );
    const rects = [...element.querySelectorAll("svg.address-mark__jazzicon rect")];
    const upstream = recorded.find(({ address }) => address === VITALIK)!;
    expect(rects.map((rect) => rect.getAttribute("fill"))).toEqual([
      "#C81477",
      ...upstream.shapes.map((shape) => shape.fill),
    ]);
    // Exact transforms are jazzicon.test's job (platform ulps); here, that they are drawn.
    expect(rects.slice(1).map((rect) => rect.getAttribute("transform")?.split(") ")[1])).toEqual(
      upstream.shapes.map((shape) => shape.transform.split(") ")[1]),
    );
    expect(element.querySelector("img")).toBeNull();
  });

  it("shows the avatar over the jazzicon only once it has loaded", () => {
    const { container } = render(
      <AddressMark
        value={VITALIK}
        className="wallet-overview__account-mark"
        shape="square"
        sources={SOURCES}
      />,
    );
    const image = mark(container).querySelector("img")!;
    expect(image.getAttribute("src")).toBe(SOURCES[0]);
    expect(image.getAttribute("alt")).toBe("");
    expect(image.getAttribute("referrerpolicy")).toBe("no-referrer");
    expect(image.getAttribute("crossorigin")).toBe("anonymous");
    expect(image.className).toBe("address-mark__avatar");
    fireEvent.load(image);
    expect(image.className).toBe("address-mark__avatar address-mark__avatar--loaded");
    expect(mark(container).querySelector("svg.address-mark__jazzicon")).not.toBeNull();
  });

  it("falls through the sources to the jazzicon, logging each failure without its URL", () => {
    const { container } = render(
      <AddressMark value={VITALIK} className="send-identicon" shape="round" sources={SOURCES} />,
    );
    const element = container.querySelector<HTMLElement>(".send-identicon")!;
    fireEvent.error(element.querySelector("img")!);
    expect(element.querySelector("img")!.getAttribute("src")).toBe(SOURCES[1]);
    fireEvent.error(element.querySelector("img")!);
    expect(element.querySelector("img")).toBeNull();
    expect(element.querySelector("svg.address-mark__jazzicon")).not.toBeNull();
    expect(warn.mock.calls).toEqual([
      ["Avatar source 1 of 2 did not load."],
      ["Avatar source 2 of 2 did not load."],
    ]);
  });

  it("drops a source that neither loads nor fails in time, but keeps a loaded one", () => {
    vi.useFakeTimers();
    try {
      const { container } = render(
        <AddressMark value={VITALIK} className="send-identicon" shape="round" sources={SOURCES} />,
      );
      act(() => vi.advanceTimersByTime(AVATAR_LOAD_TIMEOUT_MS));
      const image = container.querySelector("img")!;
      expect(image.getAttribute("src")).toBe(SOURCES[1]);
      expect(warn.mock.calls).toEqual([["Avatar source 1 of 2 timed out."]]);
      fireEvent.load(image);
      act(() => vi.advanceTimersByTime(AVATAR_LOAD_TIMEOUT_MS * 2));
      expect(container.querySelector("img")!.getAttribute("src")).toBe(SOURCES[1]);
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("starts a new source list from its first source", () => {
    const { container, rerender } = render(
      <AddressMark value={VITALIK} className="send-identicon" shape="round" sources={SOURCES} />,
    );
    fireEvent.error(container.querySelector("img")!);
    const next = ["https://example.com/b.png"];
    rerender(
      <AddressMark value={VITALIK} className="send-identicon" shape="round" sources={next} />,
    );
    expect(container.querySelector("img")!.getAttribute("src")).toBe(next[0]);
  });
});
