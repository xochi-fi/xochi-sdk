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
    [
      "date_window",
      [],
      "No payment since this order. Pending in Revolut? Capture again once it’s done.",
    ],
    ["no_row", [], "No 3.10 USD payment found in Revolut."],
    ["refused", [], "Peer didn’t accept that payment."],
    ["not_sent", [], "Nothing sent. Capture again."],
    ["no_history", [], "Peer didn’t read Revolut in time."],
    ["capture_params", [], "Peer couldn’t check the payment."],
  ])("words %s (%j)", (reason, currencies, text) => {
    expect(paymentMissText({ reason, currencies }, "3.10 USD", "Revolut")).toBe(text);
  });

  it("names the account the order pays when the buyer paid another", () => {
    expect(
      paymentMissText({ reason: "recipient", currencies: [] }, "3.10 USD", "Revolut", "maker7"),
    ).toBe("Paid to another account, not maker7.");
  });
});
