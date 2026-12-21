/**
 * The scanner finds both scheme-1 payout shapes for one recipient: standard ERC-5564
 * payments to `address(P')` (ScopeLift-built, 57-byte metadata) and legacy Xochi
 * payments to the counterfactual SimpleAccount (109-byte metadata).
 *
 * The standard announcements are ScopeLift's own output
 * (`@xochi/signer` `test/vectors/scopelift-stealth-vectors.json`); the legacy one
 * reuses the same ephemeral key with the Xochi layout. The RPC boundary is stubbed.
 */
import { readFileSync } from "node:fs";
import type { Hex, PublicClient } from "viem";
import { hexToBytes } from "viem";
import { describe, it, expect, vi, afterEach } from "vitest";
import { deriveStealthOwner, type StealthAnnouncement } from "@xochi/signer";
import { SIMPLE_ACCOUNT_FACTORY } from "@xochi/client";
import { scanAnnouncements, StealthScanIncompleteError } from "./stealth.js";

interface ScopeLiftVector {
  name: string;
  spending_priv: Hex;
  viewing_priv: Hex;
  ephemeral_pub: string;
  stealth_address: string;
  view_tag: string;
  metadata: string;
  parsed_metadata: { contractAddress: string; amount: string };
}

const { vectors } = JSON.parse(
  readFileSync(
    new URL("../../../signer/test/vectors/scopelift-stealth-vectors.json", import.meta.url),
    "utf8",
  ),
) as { vectors: ScopeLiftVector[] };
const byName = (name: string) => vectors.find((v) => v.name === name)!;

const ERC20 = byName("erc20-usdc");
const ETH = byName("eth-native");
const FOREIGN = byName("erc20-usdc-2"); // a different recipient's keys
const SPENDING = hexToBytes(ERC20.spending_priv);
const VIEWING = hexToBytes(ERC20.viewing_priv);
const MAINNET = 1;
const USDC = ERC20.parsed_metadata.contractAddress.toLowerCase();
const COUNTERFACTUAL = "0x00000000000000000000000000000000cAfEBabe";

function announcement(
  stealthAddress: string,
  ephemeralPubKey: string,
  metadata: string,
  logIndex: number,
): StealthAnnouncement {
  return {
    schemeId: 1,
    stealthAddress,
    caller: "0x0000000000000000000000000000000000000000",
    ephemeralPubKey,
    metadata,
    blockNumber: 1,
    txHash: "0xdeadbeef",
    logIndex,
  };
}

const standardErc20 = announcement(ERC20.stealth_address, ERC20.ephemeral_pub, ERC20.metadata, 0);
const standardEth = announcement(ETH.stealth_address, ETH.ephemeral_pub, ETH.metadata, 1);
const foreign = announcement(FOREIGN.stealth_address, FOREIGN.ephemeral_pub, FOREIGN.metadata, 2);
// Legacy Xochi payout for the same recipient: announced at the counterfactual, 109 bytes.
const legacy = announcement(
  COUNTERFACTUAL,
  ERC20.ephemeral_pub,
  "0x" +
    ERC20.view_tag.slice(2) +
    USDC.slice(2) +
    "a9059cbb" +
    7_000_000n.toString(16).padStart(64, "0") +
    SIMPLE_ACCOUNT_FACTORY.slice(2).toLowerCase() +
    "0".repeat(64),
  3,
);
// The owner the factory is asked about for the legacy payment.
const LEGACY_OWNER = deriveStealthOwner(legacy, SPENDING, VIEWING).stealthEOA.toLowerCase();

interface Stub {
  client: PublicClient;
  getAddress: ReturnType<typeof vi.fn>;
  balanceOf: ReturnType<typeof vi.fn>;
  getBalance: ReturnType<typeof vi.fn>;
}

/** Factory `getAddress` maps the legacy owner to the counterfactual; balances per holder. */
function stubClient(
  balances: Record<string, bigint>,
  getAddressImpl?: (owner: string) => Promise<string>,
): Stub {
  const getAddress = vi.fn(
    getAddressImpl ??
      ((owner: string) =>
        Promise.resolve(
          owner.toLowerCase() === LEGACY_OWNER ? COUNTERFACTUAL : "0x" + "99".repeat(20),
        )),
  );
  const balanceOf = vi.fn((holder: string) =>
    Promise.resolve(balances[holder.toLowerCase()] ?? 0n),
  );
  const getBalance = vi.fn(({ address }: { address: string }) =>
    Promise.resolve(balances[address.toLowerCase()] ?? 0n),
  );
  const readContract = (params: { functionName: string; args: [string, ...unknown[]] }) =>
    params.functionName === "balanceOf" ? balanceOf(params.args[0]) : getAddress(params.args[0]);
  return {
    client: { readContract, getBalance } as unknown as PublicClient,
    getAddress,
    balanceOf,
    getBalance,
  };
}

const FUNDED = {
  [ERC20.stealth_address.toLowerCase()]: 1_965_845n,
  [ETH.stealth_address.toLowerCase()]: 10n ** 16n,
  [COUNTERFACTUAL.toLowerCase()]: 7_000_000n,
};

const scan = (
  client: PublicClient,
  list: StealthAnnouncement[],
  factory = SIMPLE_ACCOUNT_FACTORY,
) =>
  scanAnnouncements(list, SPENDING, VIEWING, client, factory as Hex, MAINNET, {
    standardPayouts: true,
  });

afterEach(() => {
  vi.restoreAllMocks();
});

describe("scanAnnouncements: standard payouts match by default", () => {
  it("matches address(P') first with no option, so a caller cannot forget it", async () => {
    const stub = stubClient(FUNDED);
    const payments = await scanAnnouncements(
      [standardErc20, standardEth, foreign, legacy],
      SPENDING,
      VIEWING,
      stub.client,
      SIMPLE_ACCOUNT_FACTORY as Hex,
      MAINNET,
    );
    expect(payments.map((p) => [p.announcement.logIndex, p.accountScheme])).toEqual([
      [0, "eip7702"],
      [1, "eip7702"],
      [3, "simple_account"],
    ]);
    // The pure match never asks the factory; only the legacy row reaches it.
    expect(stub.getAddress).toHaveBeenCalledTimes(1);
  });

  it("standardPayouts: false (a chain with no pinned delegate) matches only the counterfactual", async () => {
    const stub = stubClient(FUNDED);
    const payments = await scanAnnouncements(
      [standardErc20, standardEth, foreign, legacy],
      SPENDING,
      VIEWING,
      stub.client,
      SIMPLE_ACCOUNT_FACTORY as Hex,
      MAINNET,
      { standardPayouts: false },
    );
    expect(payments.map((p) => [p.announcement.logIndex, p.accountScheme])).toEqual([
      [3, "simple_account"],
    ]);
    // Both standard announcements passed the view tag and fell through to the factory.
    expect(stub.getAddress).toHaveBeenCalledTimes(3);
  });
});

describe("scanAnnouncements: standard address(P') and legacy counterfactual", () => {
  it("finds the standard ERC-20, the standard ETH and the legacy payment, not the foreign one", async () => {
    const { client } = stubClient(FUNDED);
    const payments = await scan(client, [standardErc20, standardEth, foreign, legacy]);

    expect(
      payments.map((p) => [p.announcement.logIndex, p.accountScheme, p.tokenAddress, p.amount]),
    ).toEqual([
      [0, "eip7702", USDC, "1965845"],
      [1, "eip7702", "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee", "10000000000000000"],
      [3, "simple_account", USDC, "7000000"],
    ]);
  });

  it.each([{ ephemeralPubKey: "0x02" + "00".repeat(32) }, { metadata: "0xzz" }, { schemeId: 2 }])(
    "ignores an unusable announcement (%o) and scans the next row",
    async (changes) => {
      const { client } = stubClient(FUNDED);
      const payments = await scan(client, [{ ...standardErc20, ...changes }, standardEth]);
      expect(payments.map((payment) => payment.announcement)).toEqual([standardEth]);
    },
  );

  it("matches a standard payment without any factory call, and reads its balance at address(P')", async () => {
    const stub = stubClient(FUNDED);
    await scan(stub.client, [standardErc20]);
    expect(stub.getAddress).not.toHaveBeenCalled();
    expect(stub.balanceOf).toHaveBeenCalledWith(ERC20.stealth_address);
  });

  it("reads a native ETH payment's balance with getBalance", async () => {
    const stub = stubClient(FUNDED);
    await scan(stub.client, [standardEth]);
    expect(stub.getBalance).toHaveBeenCalledWith({ address: ETH.stealth_address });
    expect(stub.balanceOf).not.toHaveBeenCalled();
  });

  it("drops a swept standard payment and a swept legacy one", async () => {
    const { client } = stubClient({ [ETH.stealth_address.toLowerCase()]: 1n });
    const payments = await scan(client, [standardErc20, standardEth, legacy]);
    expect(payments.map((p) => p.announcement.logIndex)).toEqual([1]);
  });

  it("keeps native ETH held below its announced amount", async () => {
    // A stealth EOA that paid its own gas out of the payout holds less than
    // announced; the remainder is still the user's. Only ERC-20 payouts, which the
    // sponsored claim moves at exactly the announced amount, drop below it.
    const { client } = stubClient({ [ETH.stealth_address.toLowerCase()]: 1n });
    const payments = await scan(client, [standardEth]);
    expect(payments.map((p) => p.amount)).toEqual(["1"]);
  });

  it("keeps a standard payment whose balance read fails", async () => {
    const stub = stubClient(FUNDED);
    stub.balanceOf.mockRejectedValue(new Error("RPC down"));
    const failure = scan(stub.client, [standardErc20]);

    await expect(failure).rejects.toBeInstanceOf(StealthScanIncompleteError);
    await expect(failure).rejects.toMatchObject({
      payments: [expect.objectContaining({ announcement: standardErc20 })],
    });
  });

  it("a failed legacy fallback never hides a standard payment", async () => {
    const { client } = stubClient(FUNDED, () => Promise.reject(new Error("RPC down")));
    const err = await scan(client, [legacy, standardErc20, standardEth]).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(StealthScanIncompleteError);
    const incomplete = err as StealthScanIncompleteError;
    // The surfaced message is the RPC's own, as before.
    expect(incomplete.message).toBe("RPC down");
    expect(incomplete.payments.map((p) => [p.announcement.logIndex, p.accountScheme])).toEqual([
      [0, "eip7702"],
      [1, "eip7702"],
    ]);
  });

  it("an untrusted factory still refuses the legacy derivation, and still finds standard payments", async () => {
    const { client } = stubClient(FUNDED);
    const err = await scan(
      client,
      [standardErc20, legacy],
      "0x000000000000000000000000000000000000dEaD",
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(StealthScanIncompleteError);
    expect((err as Error).message).toMatch(/untrusted SimpleAccountFactory/);
    expect((err as StealthScanIncompleteError).payments.map((p) => p.accountScheme)).toEqual([
      "eip7702",
    ]);
  });
});
