import { expect, it } from "vitest";
import { eventId, reconcileArrivals, type Arrival } from "./stealthArrival.js";

it("tracks the same amount independently by network, transaction and log", () => {
  const event = { txHash: "0xABC", logIndex: 2 };
  const entry = (chainId: number, logIndex: number): Arrival => ({
    id: eventId(chainId, { ...event, logIndex }),
    chainId,
    status: "waiting",
    amount: "1000",
    checkedAt: 10,
  });
  const a = entry(42161, 2),
    b = entry(42161, 3),
    c = entry(1, 2);
  const previous = new Map([a, b, c].map((row) => [row.id, row]));
  const updated = reconcileArrivals(
    previous,
    [
      {
        chainId: 42161,
        checkedAt: 20,
        arriving: [b],
        confirmed: new Set(["42161:0xabc:2"]),
        empty: new Set(),
        matched: new Set(),
      },
    ],
    () => false,
  );
  expect(updated.get(a.id)).toMatchObject({ status: "confirmed", checkedAt: 20 });
  expect(updated.get(b.id)).toMatchObject({ status: "waiting", checkedAt: 20 });
  expect(updated.get(c.id)).toMatchObject({ status: "failed", checkedAt: 10 });
  const incomplete = reconcileArrivals(
    updated,
    [
      {
        chainId: 42161,
        checkedAt: 30,
        arriving: [],
        confirmed: new Set([a.id]),
        empty: new Set(),
        matched: new Set([a.id]),
        incomplete: new Error(),
      },
    ],
    () => false,
  );
  expect(incomplete.get(a.id)).toMatchObject({ status: "matched", checkedAt: 30 });
  expect(incomplete.get(b.id)).toMatchObject({ status: "failed", checkedAt: 20 });
});
