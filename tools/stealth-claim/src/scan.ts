// Announcer log scan: every ERC-5564 scheme-1 `Announcement` in a block range, filtered by
// view tag, then matched to the receiver's keys.
//
// Two matchers, kept both forever (item 416 plan §3):
// - `eip7702`: the announced address is `address(P')` itself (57-byte ERC-5564 metadata).
// - `simple_account`: the announced address is `factory.getAddress(address(P'), salt)` for a
//   factory pinned in `@xochi/client` `TRUSTED_STEALTH_FACTORIES` (109-byte Xochi metadata).
//
// REPLACE-WITH-SIGNER: item 416 adds a `P'` matching helper and vectors to @xochi/signer /
// @xochi/spec. `matchAnnouncement` below should call it once released.

import { ethers } from "ethers";
import {
  ERC5564_NATIVE_TOKEN,
  checkViewTag,
  decodeAnnouncementMetadata,
  decodeStandardAnnouncementMetadata,
  deriveStealthOwner,
  type StealthAccountScheme,
  type StealthAnnouncement,
  type StealthKeys,
} from "@xochi/signer";
import { ERC5564_ANNOUNCER, STEALTH_SCHEME_ID, trustedFactories } from "./constants.js";

const ANNOUNCER_ABI = [
  "event Announcement(uint256 indexed schemeId, address indexed stealthAddress, address indexed caller, bytes ephemeralPubKey, bytes metadata)",
];
const announcer = new ethers.Interface(ANNOUNCER_ABI);
const FACTORY = new ethers.Interface([
  "function getAddress(address owner, uint256 salt) view returns (address)",
]);
const ERC20 = new ethers.Interface(["function balanceOf(address) view returns (uint256)"]);

export const ANNOUNCEMENT_TOPIC = announcer.getEvent("Announcement")!.topicHash;

export interface ScanOptions {
  fromBlock: number;
  toBlock?: number;
  /** Blocks per eth_getLogs call; public RPCs cap the range. */
  chunk?: number;
  announcer?: string;
}

/** Every scheme-1 announcement in the range, oldest first. */
export async function fetchAnnouncements(
  provider: ethers.JsonRpcProvider,
  options: ScanOptions,
): Promise<StealthAnnouncement[]> {
  const to = options.toBlock ?? (await provider.getBlockNumber());
  const chunk = options.chunk ?? 10_000;
  const out: StealthAnnouncement[] = [];
  for (let start = options.fromBlock; start <= to; start += chunk) {
    const end = Math.min(start + chunk - 1, to);
    const logs = await provider.getLogs({
      address: options.announcer ?? ERC5564_ANNOUNCER,
      topics: [ANNOUNCEMENT_TOPIC, ethers.toBeHex(STEALTH_SCHEME_ID, 32)],
      fromBlock: start,
      toBlock: end,
    });
    for (const log of logs) {
      const parsed = announcer.parseLog(log);
      if (!parsed) continue;
      out.push({
        schemeId: Number(parsed.args.schemeId),
        stealthAddress: String(parsed.args.stealthAddress),
        caller: String(parsed.args.caller),
        ephemeralPubKey: String(parsed.args.ephemeralPubKey),
        metadata: String(parsed.args.metadata),
        blockNumber: log.blockNumber,
        txHash: log.transactionHash,
        logIndex: log.index,
      });
    }
  }
  return out;
}

export interface MatchedPayment {
  scheme: StealthAccountScheme;
  /** Address holding the funds: `address(P')`, or the legacy counterfactual account. */
  account: string;
  /** `address(P')`, the key's own address. */
  stealthEOA: string;
  ephemeralPubKey: string;
  /** Announced token and amount, from the metadata. */
  token: string;
  announcedAmount: string;
  /** Legacy only: the factory and salt the counterfactual is deployed under. */
  factory?: string;
  salt?: string;
  blockNumber: number;
  txHash: string;
  logIndex: number;
}

/**
 * Whether `announcement` pays these keys, and how. `null` for someone else's payment,
 * including a legacy one naming a factory this chain does not trust.
 */
export async function matchAnnouncement(
  provider: ethers.JsonRpcProvider,
  chainId: number,
  announcement: StealthAnnouncement,
  keys: StealthKeys,
): Promise<MatchedPayment | null> {
  if (announcement.schemeId !== STEALTH_SCHEME_ID) return null;
  // View tag first: one ECDH per announcement, a full derivation only for ~1/256 of them.
  if (!checkViewTag(announcement, keys.viewingKey)) return null;

  let owner: string;
  try {
    owner = deriveStealthOwner(announcement, keys.spendingKey, keys.viewingKey).stealthEOA;
  } catch {
    return null; // malformed ephemeral key
  }
  const announced = announcement.stealthAddress.toLowerCase();
  const base = {
    stealthEOA: owner,
    ephemeralPubKey: announcement.ephemeralPubKey,
    blockNumber: announcement.blockNumber,
    txHash: announcement.txHash,
    logIndex: announcement.logIndex,
  };

  if (owner.toLowerCase() === announced) {
    const meta = decodeStandardAnnouncementMetadata(announcement.metadata);
    return {
      ...base,
      scheme: "eip7702",
      account: owner,
      token: meta?.token ?? "",
      announcedAmount: meta ? meta.amount.toString() : "",
    };
  }

  const legacy = decodeAnnouncementMetadata(announcement.metadata);
  if (!legacy) return null;
  const factory = trustedFactories(chainId).find(
    (f) => f.toLowerCase() === legacy.factory.toLowerCase(),
  );
  if (!factory) return null;
  const counterfactual = await counterfactualAddress(provider, factory, owner, legacy.salt);
  if (counterfactual.toLowerCase() !== announced) return null;
  return {
    ...base,
    scheme: "simple_account",
    account: counterfactual,
    token: legacy.token.toLowerCase(),
    announcedAmount: legacy.amount.toString(),
    factory,
    salt: legacy.salt.toString(),
  };
}

export async function counterfactualAddress(
  provider: ethers.JsonRpcProvider,
  factory: string,
  owner: string,
  salt: bigint,
): Promise<string> {
  const result = await provider.call({
    to: factory,
    data: FACTORY.encodeFunctionData("getAddress", [owner, salt]),
  });
  return ethers.getAddress(String(FACTORY.decodeFunctionResult("getAddress", result)[0]));
}

export async function tokenBalance(
  provider: ethers.JsonRpcProvider,
  token: string,
  holder: string,
): Promise<bigint> {
  if (token.toLowerCase() === ERC5564_NATIVE_TOKEN) return provider.getBalance(holder);
  const result = await provider.call({
    to: token,
    data: ERC20.encodeFunctionData("balanceOf", [holder]),
  });
  return BigInt(ERC20.decodeFunctionResult("balanceOf", result)[0]);
}

export interface ScanResult extends MatchedPayment {
  /** Current token balance of `account`. Zero means claimed (or never paid). */
  balance: string;
  /** Code at `account`: empty, a 7702 delegation (`0xef0100…`), or a deployed account. */
  code: string;
}

export async function scan(
  provider: ethers.JsonRpcProvider,
  chainId: number,
  keys: StealthKeys,
  options: ScanOptions,
): Promise<ScanResult[]> {
  const announcements = await fetchAnnouncements(provider, options);
  const results: ScanResult[] = [];
  for (const announcement of announcements) {
    const match = await matchAnnouncement(provider, chainId, announcement, keys);
    if (!match) continue;
    const balance = match.token ? await tokenBalance(provider, match.token, match.account) : 0n;
    results.push({
      ...match,
      balance: balance.toString(),
      code: await provider.getCode(match.account),
    });
  }
  return results;
}
