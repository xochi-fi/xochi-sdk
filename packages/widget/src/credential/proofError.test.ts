/**
 * The panel's words for a failed proof or send, from real viem and
 * `@xochi/sdk` error objects nested as viem nests them (no mocks): missing
 * gas, a wallet refusal and a revert each say so plainly, and a revert with
 * an empty reason never shows viem's lead-in line on its own.
 */

import { describe, expect, it } from "vitest";
import {
  BaseError,
  ChainMismatchError,
  ContractFunctionExecutionError,
  HttpRequestError,
  InternalRpcError,
  SwitchChainError,
  TimeoutError,
  UnsupportedProviderMethodError,
  ContractFunctionRevertedError,
  InsufficientFundsError,
  RpcRequestError,
  TransactionExecutionError,
  UserRejectedRequestError,
  parseAbi,
} from "viem";
import { ProofAlreadyUsedError, withDecodedErrors } from "@xochi/sdk";

import { baseSepolia } from "viem/chains";

import { CredentialTxRevertedError } from "./flow.js";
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

  it("names the Oracle's decoded reason in words", () => {
    const said = describeProofError(
      new ProofAlreadyUsedError(`0x${"ab".repeat(32)}`),
      "Base Sepolia",
    );
    expect(said).toBe("The Oracle refused the proof: this proof is already recorded.");
  });

  it("spells out an Oracle error it has no words for", () => {
    const error = new ContractFunctionRevertedError({ abi: ABI, functionName: "x" });
    Object.assign(error, { data: { errorName: "ProofTimestampTooOld" } });
    expect(describeProofError(write(error), "Base Sepolia")).toBe(
      "The Oracle refused the proof: proof timestamp too old.",
    );
  });

  it("keeps a revert reason that mentions funds a revert, not missing gas", () => {
    const error = new ContractFunctionRevertedError({ abi: ABI, functionName: "x" });
    Object.assign(error, { reason: "Vault: insufficient funds in pool" });
    expect(describeProofError(write(error), "Base Sepolia")).toBe(
      "The Oracle refused the proof: Vault: insufficient funds in pool.",
    );
  });

  it("says a mined revert is on chain and never offers to send again", () => {
    const said = describeProofError(
      new CredentialTxRevertedError(`0x249f${"0".repeat(56)}9623`),
      "Base Sepolia",
    );
    expect(said).toBe(
      "Sent, but it reverted on chain (tx 0x249f..9623). Nothing was recorded; prove again.",
    );
  });

  it("reads a bare EIP-1193 rejection (code 4001) as declined", () => {
    expect(describeProofError({ code: 4001, message: "Request rejected" }, "Base Sepolia")).toBe(
      "You declined in your wallet. Nothing was sent.",
    );
  });

  it("reads the sdk's undecoded revert by its words: no gas on staging's send", async () => {
    // As staging's unfunded send arrives: viem's revert with the node's words,
    // wrapped by `@xochi/sdk` as `UnknownRevert` (no cause kept).
    const said = await withDecodedErrors(ABI, () =>
      Promise.reject(
        write(
          new ContractFunctionRevertedError({
            abi: ABI,
            functionName: "submitCompliance",
            message: "gas required exceeds allowance (0)",
          }),
        ),
      ),
    ).then(
      () => "resolved",
      (error: unknown) => {
        expect((error as { errorName?: string }).errorName).toBe("UnknownRevert");
        return describeProofError(error, "Base Sepolia");
      },
    );
    expect(said).toBe("Not enough ETH on Base Sepolia to pay the gas. Add some, then send again.");
  });

  it("reads an undecoded revert without words as no reason, and with words as its reason", async () => {
    const wrap = (message?: string) =>
      withDecodedErrors(ABI, () =>
        Promise.reject(
          write(
            new ContractFunctionRevertedError({
              abi: ABI,
              functionName: "submitCompliance",
              message,
            }),
          ),
        ),
      ).catch((error: unknown) => describeProofError(error, "Base Sepolia"));
    expect(await wrap()).toBe("The Oracle refused the proof and gave no reason.");
    expect(await wrap("Oracle paused")).toBe("The Oracle refused the proof: Oracle paused.");
  });

  it("reads a node's internal error as the network's own error, not unreachable", () => {
    const error = write(new InternalRpcError(new BaseError("An internal error was received.")));
    expect(describeProofError(error, "Base Sepolia")).toBe(
      "Base Sepolia returned an error. Try again.",
    );
    expect(describeProofError({ code: -32603, message: "nonce too low" }, "Base Sepolia")).toBe(
      "Base Sepolia returned an error. Try again.",
    );
  });

  it("says the wallet could not send, not the network, for a wallet's own refusal", () => {
    const error = write(new UnsupportedProviderMethodError(new BaseError("x")));
    expect(describeProofError(error, "Base Sepolia")).toBe(
      "Your wallet could not send it. Check your wallet, then try again.",
    );
  });

  it("says the wallet could not sign, not send, when it refuses the request's signature", () => {
    // personal_sign refused as unsupported (4200): nothing was being sent.
    const error = new UnsupportedProviderMethodError(
      new BaseError("The Provider does not support the requested method."),
    );
    expect(describeProofError(error, "Base Sepolia", "sign")).toBe(
      "Your wallet could not sign. Check your wallet, then try again.",
    );
    expect(describeProofError(error, "Base Sepolia", "switch")).toBe(
      "Your wallet could not switch to Base Sepolia. Check your wallet, then try again.",
    );
  });

  it("asks to switch when the wallet refuses or fails to switch network", () => {
    const error = new SwitchChainError(new BaseError("An error occurred."));
    expect(describeProofError(error, "Base Sepolia")).toBe(
      "Your wallet is on another network. Switch to Base Sepolia, then try again.",
    );
  });

  it("says a wallet on another network to switch, without viem's chain ids", () => {
    const error = new ChainMismatchError({ chain: baseSepolia, currentChainId: 1 });
    const said = describeProofError(error, "Base Sepolia");
    expect(said).toBe("Your wallet is on another network. Switch to Base Sepolia, then try again.");
    expect(said).not.toMatch(/[\u2013\u2014]|id:/);
  });

  it("says the network or the issuer could not be reached", () => {
    expect(describeProofError(new HttpRequestError({ url: "http://rpc" }), "Base Sepolia")).toBe(
      "Could not reach Base Sepolia. Check your connection, then try again.",
    );
    expect(
      describeProofError(new TimeoutError({ body: {}, url: "http://rpc" }), "Base Sepolia"),
    ).toBe("Could not reach Base Sepolia. Check your connection, then try again.");
    expect(describeProofError(new TypeError("Failed to fetch"), "Base Sepolia")).toBe(
      "Could not reach the credential issuer. Check your connection, then try again.",
    );
  });

  it("skips viem's lead-in line to the reason under it", () => {
    expect(
      describeProofError(
        new Error("The call reverted with the following reason:\nOracle paused"),
        "X",
      ),
    ).toBe("Oracle paused.");
  });

  it("never passes an en or em dash through", () => {
    expect(describeProofError(new Error("Base Sepolia \u2013 busy"), "X")).toBe(
      "Base Sepolia - busy.",
    );
  });

  it("keeps a plain error's own first line", () => {
    expect(
      describeProofError(new Error("The wallet changed during the credential proof"), "X"),
    ).toBe("The wallet changed during the credential proof.");
  });
});
