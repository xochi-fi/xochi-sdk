// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { UserRejectedRequestError } from "viem";

import {
  SIGN_STALL_MS,
  isUserRejection,
  noteSignFailure,
  resetSignFailure,
  useSignFailed,
  watchSignStall,
} from "./signFailure.js";
import { renderHook, act } from "@testing-library/react";

afterEach(() => resetSignFailure());

describe("isUserRejection", () => {
  it("knows a decline by its code, its name, or in its cause chain", () => {
    expect(isUserRejection({ code: 4001 })).toBe(true);
    expect(isUserRejection(new UserRejectedRequestError(new Error("no")))).toBe(true);
    expect(isUserRejection(new Error("wrapped", { cause: { code: 4001 } }))).toBe(true);
  });
  it("is false for a failure that is not a decline", () => {
    expect(isUserRejection(new Error("relay timed out"))).toBe(false);
    expect(isUserRejection({ code: -32603 })).toBe(false);
    expect(isUserRejection(null)).toBe(false);
  });
});

describe("the sign failure the mobile tip waits for", () => {
  it("is set by a failure, never by a decline", () => {
    const { result } = renderHook(() => useSignFailed());
    expect(result.current).toBe(false);
    act(() => noteSignFailure({ code: 4001 }));
    expect(result.current).toBe(false);
    act(() => noteSignFailure(new Error("relay timed out")));
    expect(result.current).toBe(true);
  });
});

describe("a sign request the wallet never answers", () => {
  it("counts as a failure once it stalls, and not when it settles in time", () => {
    vi.useFakeTimers();
    try {
      const { result } = renderHook(() => useSignFailed());
      const answered = watchSignStall();
      act(() => vi.advanceTimersByTime(SIGN_STALL_MS - 1));
      answered();
      act(() => vi.advanceTimersByTime(SIGN_STALL_MS));
      expect(result.current).toBe(false);
      watchSignStall();
      act(() => vi.advanceTimersByTime(SIGN_STALL_MS));
      expect(result.current).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});
