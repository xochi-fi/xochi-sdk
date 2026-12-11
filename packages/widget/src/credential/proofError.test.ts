/**
 * The panel's words for a failed proof or send, from real viem and
 * `@xochi/sdk` error objects nested as viem nests them (no mocks): missing
 * gas, a wallet refusal and a revert each say so plainly, and a revert with
 * an empty reason never shows viem's lead-in line on its own.
 */

import { describe, expect, it } from "vitest";
import {
  BaseError,
  ContractFunctionExecutionError,
  ContractFunctionRevertedError,
  InsufficientFundsError,
  RpcRequestError,
  TransactionExecutionError,
  UserRejectedRequestError,
  parseAbi,
} from "viem";
import { ProofAlreadyUsedError } from "@xochi/sdk";

import { describeProofError } from "./proofError.js";

const ABI = parseAbi(["function submitCompliance(bytes proof) returns (bool)"]);

/** viem's wrapper for a failed contract write, around `cause`. */
const write = (cause: Error) =>
  new ContractFunctionExecutionError(cause as never, {
    abi: ABI,
    functionName: "submitCompliance",
    args: ["0x"],
  });

describe("describeProofError", () => {
  it("says a wallet without gas money has too little ETH", () => {
    const error = write(
      new TransactionExecutionError(new InsufficientFundsError({ cause: new BaseError("x") }), {
        account: undefined,
        chain: undefined,
      } as never),
    );
    expect(describeProofError(error, "Base Sepolia")).toBe(
      "Not enough ETH on Base Sepolia to pay the gas. Add some, then send again.",
    );
  });

  it("reads missing gas from a node's words under a revert with an empty reason", () => {
    // As on staging: the reason sits below viem's lead-in line.
    const node = new RpcRequestError({
      body: {},
      url: "http://rpc",
      error: { code: -32000, message: "insufficient funds for gas * price + value" },
    });
    const error = write(new ContractFunctionRevertedError({ abi: ABI, functionName: "x" }));
    (error.cause as { cause?: unknown }).cause = node;
    expect(error.message.split("\n")[0]).toMatch(/reverted/);
    expect(describeProofError(error, "Base Sepolia")).toMatch(/^Not enough ETH on Base Sepolia/);
  });

  it.each(["Out of gas: gas required exceeds allowance: 0", "gas required exceeds allowance (0)"])(
    "reads a zero gas allowance (%s) as no ETH",
    (words) => {
      const node = new RpcRequestError({
        body: {},
        url: "http://rpc",
        error: { code: -32000, message: words },
      });
      expect(describeProofError(write(node), "Base Sepolia")).toMatch(/^Not enough ETH/);
    },
  );

  it("says the holder declined in the wallet", () => {
    const error = write(new UserRejectedRequestError(new Error("User rejected the request.")));
    expect(describeProofError(error, "Base Sepolia")).toBe(
      "You declined in your wallet. Nothing was sent.",
    );
  });

  it("never shows a revert's lead-in line with nothing after it", () => {
    const error = write(new ContractFunctionRevertedError({ abi: ABI, functionName: "x" }));
    const said = describeProofError(error, "Base Sepolia");
    expect(said).toBe("The Oracle refused the proof and gave no reason.");
    expect(said).not.toMatch(/following reason/);
  });

  it("names the Oracle's decoded reason", () => {
    const said = describeProofError(
      new ProofAlreadyUsedError(`0x${"ab".repeat(32)}`),
      "Base Sepolia",
    );
    expect(said).toMatch(/^The Oracle refused the proof: Proof already submitted: 0xabab/);
  });

  it("keeps a plain error's own first line", () => {
    expect(
      describeProofError(new Error("The wallet changed during the credential proof"), "X"),
    ).toBe("The wallet changed during the credential proof.");
  });
});
