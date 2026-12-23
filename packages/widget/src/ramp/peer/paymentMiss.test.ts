import { describe, expect, it } from "vitest";
import { paymentMissText } from "./paymentMiss.js";

describe("paymentMissText", () => {
  it.each([
    ["currency", ["SGD"], "Paid in SGD, not USD."],
    ["currency", ["SGD", "CAD"], "Paid in SGD or CAD, not USD."],
    ["currency", [], "Not paid in USD."],
    ["amount", [], "No payment of exactly 3.10 USD."],
    ["recipient", [], "Paid to another account."],
    ["not_completed", [], "Payment still pending in Revolut."],
    ["date_window", [], "No payment since this order."],
    ["no_row", [], "No 3.10 USD payment found in Revolut."],
    ["refused", [], "Peer didn’t accept that payment."],
    ["wallet_declined", [], "Not confirmed in wallet. Nothing sent."],
    ["no_history", [], "Peer didn’t read Revolut in time."],
    ["capture_params", [], "Peer couldn’t check the payment."],
  ])("words %s (%j)", (reason, currencies, text) => {
    expect(paymentMissText({ reason, currencies }, "3.10 USD", "Revolut")).toBe(text);
  });
});
