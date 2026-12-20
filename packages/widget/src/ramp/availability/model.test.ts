import { describe, expect, it } from "vitest";
import type { RampAvailability } from "@xochi/client";
import { fetchPeerCapabilities, peerConfiguration } from "../peer/index.js";
import { buildRampIntent, nextExpiry, parseRampAmount, preferredRail, railCard } from "./model.js";
import { RECORDED_AT, recordedReads } from "../../test/rampPort.js";

const ACCOUNT = "0x1111111111111111111111111111111111111111";
const settlement = peerConfiguration().settlement;

async function wiseOffer() {
  const intent = buildRampIntent({
    direction: "onramp",
    amount: "25000000",
    currency: "USD",
    recipient: ACCOUNT,
    settlement,
  });
  const clock = { t: RECORDED_AT };
  const result = await fetchPeerCapabilities(intent, {
    user: ACCOUNT,
    reads: recordedReads({ account: ACCOUNT, clock }),
    now: () => clock.t,
  });
  return { intent, offer: result.offers.find((o) => o.rail.id === "wise")! };
}

describe("parseRampAmount", () => {
  it.each([
    ["25", "25000000"],
    ["0.5", "500000"],
    ["007.000001", "7000001"],
    ["12345678901234567890", "12345678901234567890000000"],
  ])("reads %s exactly as %s", (input, atomic) => {
    expect(parseRampAmount(input)).toBe(atomic);
  });
  it.each(["", "0", "0.000000", "-1", "1e6", "1.0000001", "1,5", " ", "0x10", "Infinity"])(
    "refuses %j",
    (input) => {
      expect(parseRampAmount(input)).toBeUndefined();
    },
  );
});

describe("railCard", () => {
  it("is selectable only while checkRampOffer accepts the fresh offer", async () => {
    const { intent, offer } = await wiseOffer();
    expect(railCard(offer, intent, settlement, RECORDED_AT).selectable).toBe(true);
    const until = Date.parse((offer.availability as { valid_until: string }).valid_until);
    expect(nextExpiry([offer], RECORDED_AT)).toBe(until);
    const late = railCard(offer, intent, settlement, until);
    expect(late).toMatchObject({ selectable: false, state: "expired" });
    // Another amount is not proven by this quote.
    const other = {
      ...intent,
      exact: { ...intent.exact, money: { ...intent.exact.money, atomic: "26000000" } },
    };
    expect(railCard(offer, other as typeof intent, settlement, RECORDED_AT).selectable).toBe(false);
  });

  it.each<RampAvailability>([
    { state: "setup_required", requirement_codes: ["peer_dispute_stake"] },
    { state: "setup_required", requirement_codes: ["some_new_requirement"] },
    { state: "setup_required", requirement_codes: ["peer_identity_enrollment"] },
    { state: "setup_required", requirement_codes: ["maker_account_setup"] },
    { state: "temporarily_unavailable", reason_code: "capability_unavailable" },
    { state: "not_supported", reason_code: "capability_unavailable" },
    { state: "availability_unknown", reason_code: "brand_new_code" },
  ])("never makes $state selectable and always says why", async (availability) => {
    const { intent, offer } = await wiseOffer();
    const card = railCard({ ...offer, availability }, intent, settlement, RECORDED_AT);
    expect(card.selectable).toBe(false);
    expect(card.state).toBe(availability.state);
    expect(card.reason.length).toBeGreaterThan(10);
    expect(card.next?.length).toBeGreaterThan(10);
  });

  it.each(["peer_identity_enrollment", "maker_account_setup"])(
    "explains %s in words, never as a bare code or a launch promise",
    async (code) => {
      const { intent, offer } = await wiseOffer();
      const availability: RampAvailability = { state: "setup_required", requirement_codes: [code] };
      const card = railCard({ ...offer, availability }, intent, settlement, RECORDED_AT);
      expect(card.status).toBe("Setup required");
      expect(`${card.reason} ${card.next}`).not.toContain(code);
      expect(`${card.reason} ${card.next}`).not.toMatch(/coming soon/i);
    },
  );
});

describe("preferredRail", () => {
  const estimate = (offerId: string, pay: string, receive: string) => ({
    offerId,
    pay: { atomic: pay },
    receive: { atomic: receive },
  });
  const choices = [
    { id: "wise", offerId: "o1" },
    { id: "revolut", offerId: "o2" },
    { id: "venmo", offerId: "o3" },
  ];
  const estimates = [
    estimate("o1", "26000000", "24000000"),
    estimate("o2", "25500000", "24900000"),
    estimate("o3", "25900000", "24500000"),
  ];
  it("prefers the app used last while it is still a choice", () => {
    expect(preferredRail({ direction: "onramp", choices, estimates, last: "venmo" })).toBe("venmo");
    expect(preferredRail({ direction: "onramp", choices, estimates, last: "zelle" })).toBe(
      "revolut",
    );
  });
  it("else picks the least to pay for Buy and the most received for Cash out", () => {
    expect(preferredRail({ direction: "onramp", choices, estimates })).toBe("revolut");
    expect(preferredRail({ direction: "offramp", choices, estimates })).toBe("revolut");
    expect(
      preferredRail({ direction: "offramp", choices, estimates: [estimates[0], estimates[2]] }),
    ).toBe("venmo");
  });
  it("falls back to the first choice, and never names anything else", () => {
    expect(preferredRail({ direction: "offramp", choices, estimates: [] })).toBe("wise");
    expect(preferredRail({ direction: "offramp", choices: [], estimates })).toBeUndefined();
  });
});
