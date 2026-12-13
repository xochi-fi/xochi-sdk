// Pinned addresses. Nothing here comes from a server: every pin is either imported from a
// published @xochi package or is a public L1 bridge contract named in its chain's docs.

import {
  SIMPLE_ACCOUNT_FACTORY,
  STEALTH_ACCOUNT_SALT,
  TRUSTED_7702_DELEGATES,
  TRUSTED_STEALTH_FACTORIES,
} from "@xochi/client";
import { ENTRYPOINT_V08_ADDRESS, ERC5564_ANNOUNCER, STEALTH_SCHEME_ID } from "@xochi/signer";

export { ENTRYPOINT_V08_ADDRESS, ERC5564_ANNOUNCER, STEALTH_SCHEME_ID };
export { SIMPLE_ACCOUNT_FACTORY, STEALTH_ACCOUNT_SALT };

/**
 * Delegates `address(P')` may be pointed at under EIP-7702, per chain.
 *
 * REPLACE-WITH-CLIENT: item 416 pins `TRUSTED_SIMPLE7702_DELEGATES` per chain in
 * `@xochi/client`. Until that release, this reads the existing `TRUSTED_7702_DELEGATES`
 * (1 and 8453). A chain with no entry refuses the UserOp path; path (a) still works.
 */
export function trustedDelegates(chainId: number): readonly string[] {
  return TRUSTED_7702_DELEGATES[chainId] ?? [];
}

/** SimpleAccount factories a legacy payout may be matched and deployed under, per chain. */
export function trustedFactories(chainId: number): readonly string[] {
  return TRUSTED_STEALTH_FACTORIES[chainId] ?? [];
}

/** OP Stack chains: an L2 transaction also pays an L1 data fee out of the sender's balance. */
export const OP_STACK_CHAINS: ReadonlySet<number> = new Set([10, 8453, 84532]);

/** OP Stack `GasPriceOracle` predeploy (`getL1Fee(bytes)`). */
export const OP_GAS_PRICE_ORACLE = "0x420000000000000000000000000000000000000F";

/**
 * L1 forced-inclusion entry points, Ethereum mainnet.
 *
 * - 42161: Arbitrum One delayed `Inbox` (`sendL2Message`). After the force-inclusion
 *   delay, anyone may call `SequencerInbox.forceInclusion` to include it.
 * - 8453: Base `OptimismPortal` proxy (`depositTransaction`). Deposits are derived into
 *   L2 blocks whatever the sequencer does.
 */
export const FORCE_INCLUSION: Readonly<
  Record<number, { kind: "arbitrum-inbox" | "op-portal"; address: string }>
> = {
  42161: { kind: "arbitrum-inbox", address: "0x4Dbd4fc535Ac27206064B68FfCf827b0A60BAB3f" },
  8453: { kind: "op-portal", address: "0x49048044D57e1C92A77f79988d21Fa8fAF74E97e" },
};

/** Arbitrum L2 message kind for a signed L2 transaction (`L2MessageType_signedTx`). */
export const ARBITRUM_L2_MESSAGE_SIGNED_TX = "0x04";
