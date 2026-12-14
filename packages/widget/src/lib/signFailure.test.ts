// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { UserRejectedRequestError } from "viem";

import {
  isUserRejection,
  noteSignFailure,
  resetSignFailure,
  useSignFailed,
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
