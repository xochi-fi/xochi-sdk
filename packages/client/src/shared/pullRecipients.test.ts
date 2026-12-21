import { describe, expect, it } from "vitest";
import { getAddress } from "viem";
import {
  assertPullMatchesIntent,
  ERC3009_TYPES,
  PERMIT2_ADDRESS,
  PERMIT2_TYPES,
} from "@xochi/signer";
import { SUPPORTED_CHAIN_IDS } from "./chains.js";
import {
  RIDDLER_SOLVER_WALLET,
  TRUSTED_PULL_RECIPIENTS,
  XOCHI_PULL_PERMIT2,
  trustedPullRecipients,
} from "./pullRecipients.js";

const SOLVER = "0x8d7d8AcfC25E999273394F7Ab44C239806724e2B";
const PULL2 = "0xE9B020941015e428876f60C1979B3fc2A38a2f53";
const SWEPT = "0x97D447561fDe10E959E782a29411D8F89586d80b";
const OTHER = "0x000000000000000000000000000000000000dEaD";

describe("TRUSTED_PULL_RECIPIENTS (golden)", () => {
  it("is exactly the reviewed Riddler production matrix", () => {
    // Changing this table moves who may receive origin funds: review it against
    // the deployment record named in pullRecipients.ts, never a capabilities read.
    expect(TRUSTED_PULL_RECIPIENTS).toEqual({
      1: {
        erc3009: ["0xC955fE2d64fe40e7208e9Daf33acEC3b0f577025", SOLVER],
        permit2: [PULL2, SOLVER],
      },
      10: {
        erc3009: ["0xB5eE8694E4b3F0bC19fb73612cbE16Dc0ddfBa89", SOLVER],
        permit2: [PULL2, SOLVER],
      },
      137: {
        erc3009: ["0xaA7D2343Ef76Fd8594Ad836E682Dd270C700c528", SOLVER],
        permit2: [PULL2, SOLVER],
      },
      8453: {
        erc3009: ["0xaA8FDA73906293A0A3Cd8e057Db97670944A46F8", SOLVER],
        permit2: [PULL2, SOLVER],
      },
      42161: {
        erc3009: ["0x0A00b656e2363eDa59055b285A1ba025c335D7C0", SOLVER],
        permit2: [PULL2, SOLVER],
      },
      4663: { permit2: [PULL2, SOLVER] },
      5042: { erc3009: [SOLVER], permit2: [SOLVER] },
      100: { permit2: [SOLVER] },
    });
    expect(RIDDLER_SOLVER_WALLET).toBe(SOLVER);
    expect(XOCHI_PULL_PERMIT2).toBe(PULL2);
  });

  it("covers every supported chain, and only those", () => {
    expect(Object.keys(TRUSTED_PULL_RECIPIENTS).map(Number).sort()).toEqual(
      [...SUPPORTED_CHAIN_IDS].sort(),
    );
  });

  it("lists only EIP-55 checksummed, nonzero addresses, and never the swept wallet", () => {
    for (const entry of Object.values(TRUSTED_PULL_RECIPIENTS)) {
      for (const address of [...(entry.erc3009 ?? []), ...(entry.permit2 ?? [])]) {
        expect(getAddress(address)).toBe(address);
        expect(address.toLowerCase()).not.toBe(SWEPT.toLowerCase());
        expect(/^0x0{40}$/i.test(address)).toBe(false);
      }
    }
  });

  it("is frozen", () => {
    expect(Object.isFrozen(TRUSTED_PULL_RECIPIENTS)).toBe(true);
    expect(Object.isFrozen(TRUSTED_PULL_RECIPIENTS[8453])).toBe(true);
    expect(Object.isFrozen(TRUSTED_PULL_RECIPIENTS[8453]!.erc3009)).toBe(true);
  });
});

describe("trustedPullRecipients", () => {
  it("is the trusted matrix when the host narrows nothing", () => {
    expect(trustedPullRecipients()).toEqual(TRUSTED_PULL_RECIPIENTS);
  });

  it("narrows, case-insensitively, and drops what the trusted list does not hold", () => {
    const pins = trustedPullRecipients({
      erc3009: [` ${"0xaA8FDA73906293A0A3Cd8e057Db97670944A46F8".toLowerCase()} `, SWEPT, OTHER],
      permit2: [PULL2.toLowerCase(), OTHER],
    });
    expect(pins[8453]).toEqual({
      erc3009: ["0xaA8FDA73906293A0A3Cd8e057Db97670944A46F8"],
      permit2: [PULL2],
    });
    // Base's proxy authorizes nothing on Ethereum, and the solver was narrowed out.
    expect(pins[1]).toEqual({ permit2: [PULL2] });
    expect(pins[100]).toEqual({});
  });

  it("refuses a method narrowed to an empty list", () => {
    const pins = trustedPullRecipients({ erc3009: [], permit2: [] });
    for (const chainId of SUPPORTED_CHAIN_IDS) expect(pins[chainId]).toEqual({});
  });

  it("lets a per-chain ERC-3009 list replace the flat one for that chain only", () => {
    const pins = trustedPullRecipients({ erc3009: [], erc3009ByChain: { 5042: [SOLVER] } });
    expect(pins[5042]).toEqual({ erc3009: [SOLVER], permit2: [SOLVER] });
    expect(pins[8453]).toEqual({ permit2: [PULL2, SOLVER] });
  });

  it("takes no trusted table from its caller", () => {
    expect(trustedPullRecipients.length).toBeLessThanOrEqual(1);
    const widen = trustedPullRecipients as unknown as (
      host: object,
      trusted: object,
    ) => ReturnType<typeof trustedPullRecipients>;
    const pins = widen(
      {},
      { 8453: { erc3009: [OTHER], permit2: [OTHER] }, 31337: { erc3009: [OTHER] } },
    );
    expect(pins).toEqual(TRUSTED_PULL_RECIPIENTS);
    expect(pins[31337]).toBeUndefined();
  });

  it("can never widen: no input adds an address or a chain", () => {
    const pins = trustedPullRecipients({
      erc3009: [OTHER, SWEPT],
      erc3009ByChain: { 8453: [OTHER], 31337: [OTHER] },
      permit2: [OTHER, SWEPT],
    });
    for (const entry of Object.values(pins)) expect(entry).toEqual({});
    expect(pins[31337]).toBeUndefined();
  });
});

describe("assertPullMatchesIntent under the trusted pin", () => {
  const WALLET = "0x1111111111111111111111111111111111111111";
  const deadline = () => Math.floor(Date.now() / 1000) + 600;

  function served(chainId: number, kind: "erc3009" | "permit2", recipient: string) {
    const token = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
    const d = deadline();
    return {
      eip712: {
        message: {
          wallet: WALLET,
          fromChainId: chainId,
          fromToken: token,
          fromAmount: "1000000",
          deadline: d,
        },
      },
      pull_authorization:
        kind === "erc3009"
          ? {
              domain: { name: "USD Coin", version: "2", chainId, verifyingContract: token },
              types: ERC3009_TYPES,
              primaryType: "ReceiveWithAuthorization",
              message: {
                from: WALLET,
                to: recipient,
                value: "1000000",
                validAfter: 0,
                validBefore: d,
              },
            }
          : {
              domain: { name: "Permit2", chainId, verifyingContract: PERMIT2_ADDRESS },
              types: PERMIT2_TYPES,
              primaryType: "PermitWitnessTransferFrom",
              message: {
                permitted: { token, amount: "1000000" },
                spender: recipient,
                nonce: "1",
                deadline: d,
                witness: { orderId: `0x${"11".repeat(32)}` },
              },
            },
    };
  }

  const check = (chainId: number, kind: "erc3009" | "permit2", recipient: string) => () =>
    assertPullMatchesIntent(served(chainId, kind, recipient), {
      expectedPullRecipients: trustedPullRecipients(),
    });

  it.each([
    [8453, "erc3009", "0xaA8FDA73906293A0A3Cd8e057Db97670944A46F8"],
    [8453, "erc3009", SOLVER],
    [8453, "permit2", PULL2],
    [4663, "permit2", PULL2],
    [5042, "erc3009", SOLVER],
    [100, "permit2", SOLVER],
  ] as const)("accepts chain %i %s to %s", (chainId, kind, recipient) => {
    expect(check(chainId, kind, recipient)).not.toThrow();
  });

  it.each([
    [8453, "erc3009", OTHER],
    [8453, "permit2", OTHER],
    [8453, "erc3009", SWEPT],
    [8453, "erc3009", "0xC955fE2d64fe40e7208e9Daf33acEC3b0f577025"],
    [100, "permit2", PULL2],
    [5042, "permit2", PULL2],
    [4663, "erc3009", SOLVER],
    [100, "erc3009", SOLVER],
  ] as const)("refuses chain %i %s to %s", (chainId, kind, recipient) => {
    expect(check(chainId, kind, recipient)).toThrow(/Refusing to sign/);
  });
});
