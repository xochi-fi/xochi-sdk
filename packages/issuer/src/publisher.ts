/**
 * Broadcasting `publishCredentialRoot` from the publisher account, with the
 * outcome confirmed on chain rather than inferred from the transport.
 *
 * The refresh timer broadcasts from the same publisher account, and an RPC
 * may retry a send the node already accepted. So a send can fail with a
 * nonce race ("nonce too low", "already known", "replacement transaction
 * underpriced") although the root lands, or a second send can revert because
 * the first one already published the root (the Oracle refuses a repeat).
 * A send whose answer is lost (HTTP error, timeout) may also have reached the
 * node. In each case the Oracle is the authority: the root counts as published when
 * the Oracle records it for this provider, and the transaction is the one that
 * emitted its `CredentialRootPublished`. Only an uncertain send whose root is
 * not on chain after a wait is retried, once, with a fresh account nonce.
 *
 * A landed send (receipt status 1) is read back before it counts: the root
 * must read live on the Oracle at the receipt's block. A load-balanced public
 * RPC (ethereum-sepolia-rpc.publicnode.com) can route that read to a node that
 * has not seen the block yet, so it is read again after each of
 * `READ_BACK_DELAYS_MS` and only fails when every read does.
 */

import { ERC8262Oracle } from "@xochi/sdk";
import { ORACLE_ABI } from "@xochi/sdk/abis";
import {
  BaseError,
  HttpRequestError,
  NonceTooLowError,
  TimeoutError,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";

import { formatError, type Logger } from "./log.ts";

const RECEIPT_TIMEOUT_MS = 180_000;
/** How far back to look for the root's event (blocks). */
const EVENT_LOOKBACK_BLOCKS = 5_000n;
/** Delays between read-backs of a landed root: 5 reads over 10 s. */
export const READ_BACK_DELAYS_MS: readonly number[] = [1_000, 2_000, 3_000, 4_000];

/** A node answer meaning another transaction (possibly ours) holds the account nonce. */
export function isNonceRace(error: unknown): boolean {
  if (error instanceof BaseError && error.walk((cause) => cause instanceof NonceTooLowError)) {
    return true;
  }
  const texts: string[] = [];
  let current: unknown = error;
  for (let depth = 0; depth < 8 && current instanceof Error; depth += 1) {
    texts.push(current.message, String((current as { details?: unknown }).details ?? ""));
    current = current.cause;
  }
  return /nonce too low|nonce has already been used|replacement transaction underpriced|already known|already imported/i.test(
    texts.join("\n"),
  );
}

/** The send's outcome is unknown: the request may have reached the node. */
export function isLostAnswer(error: unknown): boolean {
  return (
    error instanceof BaseError &&
    error.walk((cause) => cause instanceof HttpRequestError || cause instanceof TimeoutError) !==
      null
  );
}

export interface RootPublication {
  root: Hex;
  cid: string;
  notBefore: bigint;
  notAfter: bigint;
  signature: Hex;
}

export interface RootPublisherOptions {
  publicClient: PublicClient;
  oracle: ERC8262Oracle;
  oracleAddress: Address;
  chainId: number;
  providerId: number;
  logger: Logger;
  /** How long to wait for a raced root to appear on chain (ms). */
  confirmTimeoutMs?: number;
  pollIntervalMs?: number;
  /** Override of `READ_BACK_DELAYS_MS` (tests). */
  readBackDelaysMs?: readonly number[];
}

export class RootPublisher {
  private readonly options: RootPublisherOptions;

  constructor(options: RootPublisherOptions) {
    this.options = options;
  }

  /** Publish and return the hash of the transaction that put the root on chain. */
  async publish(publication: RootPublication): Promise<Hex> {
    const { logger } = this.options;
    let hash: Hex;
    try {
      hash = await this.send(publication);
    } catch (error) {
      if (!isNonceRace(error) && !isLostAnswer(error)) throw error;
      logger.log("warn", "publish_unconfirmed", { error: formatError(error) });
      const landed = await this.waitForRoot(publication.root, this.options.confirmTimeoutMs);
      if (landed !== null) return landed;
      logger.log("warn", "publish_retry", { root: publication.root });
      hash = await this.send(publication);
    }
    const receipt = await this.options.publicClient.waitForTransactionReceipt({
      hash,
      timeout: RECEIPT_TIMEOUT_MS,
    });
    if (receipt.status === "success") {
      await this.readBack(publication.root, receipt.blockNumber, hash);
      return hash;
    }
    // A reverted send can follow an earlier send of the same root that landed.
    const landed = await this.findPublication(publication.root);
    if (landed !== null) {
      logger.log("warn", "publish_reverted_root_on_chain", { reverted: hash, tx: landed });
      return landed;
    }
    throw new Error(`publishCredentialRoot ${hash} reverted`);
  }

  /**
   * The transaction that published `root` for this provider, or null when the
   * Oracle has no such root.
   */
  async findPublication(root: Hex): Promise<Hex | null> {
    const { publicClient, oracleAddress, providerId } = this.options;
    const head = await publicClient.getBlockNumber();
    const events = await publicClient.getContractEvents({
      address: oracleAddress,
      abi: ORACLE_ABI,
      eventName: "CredentialRootPublished",
      args: { providerId: BigInt(providerId), root },
      fromBlock: head > EVENT_LOOKBACK_BLOCKS ? head - EVENT_LOOKBACK_BLOCKS : 0n,
      toBlock: head,
    });
    const event = events.at(-1);
    if (event === undefined || event.transactionHash === null) return null;
    const recorded = await this.options.oracle.getCredentialRoot(root);
    if (recorded.providerId !== BigInt(providerId) || recorded.revoked) return null;
    return event.transactionHash;
  }

  /**
   * Read `root` back at `blockNumber` (the receipt's) until the Oracle reports
   * it live. A not-live answer or a read error (a node behind that block) is
   * retried after each delay; the publish fails only when the reads run out.
   */
  private async readBack(root: Hex, blockNumber: bigint, tx: Hex): Promise<void> {
    const { publicClient, oracleAddress, chainId, logger } = this.options;
    const delays = this.options.readBackDelaysMs ?? READ_BACK_DELAYS_MS;
    const reads = delays.length + 1;
    let lastError: unknown;
    for (let attempt = 0; ; attempt += 1) {
      let outcome: string;
      try {
        const live = await publicClient.readContract({
          address: oracleAddress,
          abi: ORACLE_ABI,
          functionName: "isValidCredentialRoot",
          args: [root],
          blockNumber,
        });
        if (live) return;
        outcome = "not live";
        lastError = undefined;
      } catch (error) {
        outcome = formatError(error);
        lastError = error;
      }
      const delay = delays[attempt];
      if (delay === undefined) break;
      logger.log("warn", "publish_read_back_retry", {
        chainId,
        root,
        tx,
        block: blockNumber.toString(),
        read: attempt + 1,
        reads,
        delayMs: delay,
        outcome,
      });
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
    logger.log("error", "publish_read_back_failed", {
      chainId,
      root,
      tx,
      block: blockNumber.toString(),
      reads,
    });
    throw new Error(
      `root ${root} not live on chain ${String(chainId)} at block ${blockNumber.toString()} after ${String(reads)} reads (tx ${tx})`,
      { cause: lastError },
    );
  }

  private async waitForRoot(root: Hex, timeoutMs = 60_000): Promise<Hex | null> {
    const deadline = Date.now() + timeoutMs;
    const interval = this.options.pollIntervalMs ?? 2_000;
    for (;;) {
      const landed = await this.findPublication(root);
      if (landed !== null || Date.now() >= deadline) return landed;
      await new Promise((resolve) => setTimeout(resolve, interval));
    }
  }

  private send(publication: RootPublication): Promise<Hex> {
    return this.options.oracle.publishCredentialRoot(
      this.options.providerId,
      publication.root,
      publication.cid,
      publication.notBefore,
      publication.notAfter,
      publication.signature,
    );
  }
}
