// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { expect, it } from "vitest";
import { useRampAttention } from "./useRampAttention.js";

it("replaces live reasons per operation, including processing, and isolates wallet changes", () => {
  const { result, rerender } = renderHook(
    (address: string | undefined) => useRampAttention(address, [], []),
    { initialProps: "alice" as string | undefined },
  );
  const first = result.current.observe;
  act(() => {
    first("onramp", "a", [["xochi", "route_failed"]]);
    first("onramp", "b", [["peer", "peer_in_doubt"]]);
    first("offramp", "a", [["peer", "peer_in_doubt"]], "display");
    first("onramp", "a", []);
  });
  expect(result.current.needs("onramp")).toBe(true);
  act(() => first("onramp", "b", []));
  expect(result.current.needs("onramp")).toBe(false);
  expect(result.current.needs("offramp")).toBe(true);
  act(() => first("offramp", "a", [], "forget"));
  expect(result.current.needs("offramp")).toBe(false);
  rerender("bob");
  act(() => first("onramp", "a", [["peer", "peer_in_doubt"]]));
  expect(result.current.needs("onramp")).toBe(false);
  expect(result.current.needs("offramp")).toBe(false);
  act(() => result.current.observe("offramp", "b", [["peer", "peer_in_doubt"]], "display"));
  rerender("alice");
  act(() => first("offramp", "a", [["peer", "peer_in_doubt"]], "display"));
  expect(result.current.needs("offramp")).toBe(false);
  rerender(undefined);
  expect(result.current.needs("offramp")).toBe(false);
});
