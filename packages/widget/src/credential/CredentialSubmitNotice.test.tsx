// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";

import { CredentialSubmitNotice } from "./CredentialSubmitNotice.js";
import { submitNotice } from "./disclosure.js";
import { TEST_CREDENTIAL_ATTRIBUTE } from "./request.js";

afterEach(cleanup);

const notice = submitNotice({
  network: "Base Sepolia",
  chainId: 84532,
  issuerHost: "issuer-stg.xochi.fi",
  credential: {
    providerId: 1n,
    submitter: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
    credentialType: 1,
    credentialAttribute: BigInt(TEST_CREDENTIAL_ATTRIBUTE),
  },
});

function setup() {
  const answers: boolean[] = [];
  render(
    <CredentialSubmitNotice
      notice={notice}
      onConfirm={() => answers.push(true)}
      onDecline={() => answers.push(false)}
    />,
  );
  return answers;
}

it("shows one line, with the details collapsed", () => {
  setup();
  const group = screen.getByRole("group", { name: "Before you send the proof" });
  expect(group.textContent).toContain(
    "Sending this proof creates a public, permanent record on Base Sepolia (testnet).",
  );
  const details = group.querySelector("details");
  expect(details?.open).toBe(false);
  expect(screen.getByText("What this reveals").tagName).toBe("SUMMARY");
  expect(group.querySelectorAll("li")).toHaveLength(notice.details.length);
});

it("sends only on Send proof", () => {
  const answers = setup();
  fireEvent.click(screen.getByRole("button", { name: "Send proof" }));
  expect(answers).toEqual([true]);
});

it("declines on Not now", () => {
  const answers = setup();
  fireEvent.click(screen.getByRole("button", { name: "Not now" }));
  expect(answers).toEqual([false]);
});
