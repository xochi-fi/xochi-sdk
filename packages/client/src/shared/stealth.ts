/**
 * Stealth settlement constants: the SimpleAccount factory + salt a stealth
 * payout is derived against, and the per-chain allowlist that bounds which
 * advertised factory may be followed.
 *
 * @see https://eips.ethereum.org/EIPS/eip-5564
 * @see https://eips.ethereum.org/EIPS/eip-6538
 */

import { CHAIN_IDS } from "./chains.js";

/**
 * SimpleAccountFactory (v0.8) for the counterfactual stealth destination.
 * Salt is 0: one account per stealth EOA.
 *
 * Canonical home for a security-critical address the client and the worker
 * both need; never declare a second copy.
 */
export const SIMPLE_ACCOUNT_FACTORY = "0x13E9ed32155810FDbd067D4522C492D6f68E5944";

/** CREATE2 salt for the stealth SimpleAccount. One account per stealth EOA. */
export const STEALTH_ACCOUNT_SALT = 0;

/**
 * Factories a stealth payout may be derived against, PER DESTINATION CHAIN.
 *
 * The client FOLLOWS the solver-advertised factory rather than its own pin
 * (#302): if the two disagree they derive different counterfactual addresses
 * and the recipient cannot find their money. This list bounds what may be
 * followed, in place of a hard pin.
 *
 * Nothing else constrains WHAT may be advertised. The factory decides who owns
 * the account the payout lands in, so an advertised factory that deploys an
 * account owned by someone else is theft, and both sides would have agreed on
 * it. This is the trust anchor the advertised value is checked against: follow
 * the solver, but only into a factory this build already knows.
 *
 * Keyed by chain rather than a flat list because the capability matrix is
 * per-chain: a flat list would accept a factory legitimate on one chain as
 * authorization for another. Only chains with an explicitly verified factory
 * deployment are listed; an unlisted chain has no trusted factory and fails
 * closed.
 *
 * ROTATION: ship a build listing both the old and new factory for that chain,
 * let the solver flip, then drop the old one. Staging it that way keeps the
 * allowlist fail-closed without a window where stealth is refused.
 */
export const TRUSTED_STEALTH_FACTORIES: Readonly<Record<number, readonly string[]>> = {
  [CHAIN_IDS.ethereum]: [SIMPLE_ACCOUNT_FACTORY],
  // Riddler#1104. Checked 2026-10-23: runtime codehash identical to chain 1's
  // (0xa2e63515...b991b7) and getAddress(owner, 0) returns the same account, so
  // a recipient's counterfactual is the same address on both chains. Staging
  // E2E 2026-10-22: settle, announce, scan and claim on 8453.
  [CHAIN_IDS.base]: [SIMPLE_ACCOUNT_FACTORY],
  // Riddler item 274 (SimpleAccount payouts, claims sponsored through Pimlico).
  // Checked 2026-12-13, read-only, against arb1.arbitrum.io and PublicNode (both
  // 42161), compared with Base and Ethereum on PublicNode: runtime codehash
  // 0xa2e635152a61e180383c7afc045620b7461ef6f43ba27d592262513106b991b7 on all
  // three chains; accountImplementation() is 0x28426d75...9ec3 on all three and
  // its entryPoint() is the v0.8 EntryPoint; getAddress(0x11..11, 0) returns
  // 0x4cC29c4A...37c2 and getAddress(0x..DeaDBeef, 7) returns 0xC6AdDe87...5DA1
  // on all three, so a recipient's counterfactual is the same address across
  // chains. Claims on 42161 are client-signed (claim/prepare then claim/submit)
  // only; Riddler refuses the server-signed /xochi/claim off 8453 and 1.
  [CHAIN_IDS.arbitrum]: [SIMPLE_ACCOUNT_FACTORY],
  // Riddler item 368 (Base USDC to Polygon USDC). Checked 2026-12-23, read-only, on
  // PublicNode and polygon.drpc.org (both 137), compared with 1, 8453 and 42161 on
  // PublicNode: the same factory codehash (0xa2e63515...b991b7), the same
  // accountImplementation() 0x28426d75...9ec3 with the same codehash and the v0.8
  // EntryPoint, and the same two getAddress counterfactuals as listed for 42161. The
  // ERC-5564 announcer codehash also matches; the EntryPoint and the ERC-6538 registry
  // differ from 42161's only in their cached chain id and EIP-712 domain separator.
  // Claims on 137 are client-signed only, as on 42161. No 7702 delegate is listed.
  [CHAIN_IDS.polygon]: [SIMPLE_ACCOUNT_FACTORY],
  // Riddler item 368 (Robinhood Chain staging preview). Checked 2026-12-23, read-only, on
  // rpc.mainnet.chain.robinhood.com, PublicNode and robinhood.drpc.org (all 4663), compared
  // with 1, 8453, 42161 and 137 on PublicNode: the same factory codehash
  // (0xa2e63515...b991b7), the same accountImplementation() 0x28426d75...9ec3 with the same
  // codehash and the v0.8 EntryPoint, and the same two getAddress counterfactuals as listed
  // for 42161. The ERC-5564 announcer and EntryPoint v0.7 codehashes also match;
  // EntryPoint v0.8 and the ERC-6538 registry differ from 42161's only in their cached chain
  // id and EIP-712 domain separator. Claims on 4663 are client-signed only, as on 42161. No
  // 7702 delegate is listed (see TRUSTED_7702_DELEGATES).
  [CHAIN_IDS.robinhood]: [SIMPLE_ACCOUNT_FACTORY],
};

/**
 * Whether a factory may be used to derive a stealth payout ON THIS CHAIN.
 *
 * Case-insensitive: EVM addresses compare case-insensitively and the capability
 * matrix preserves whatever casing the solver sent. Absent address, absent
 * chain, or a chain with no listed factory all return false, because "we have
 * no entry for this" and "this is fine" must not be the same answer about who
 * receives someone's money.
 */
export function isTrustedStealthFactory(
  address: string | undefined | null,
  chainId: number | undefined | null,
  trusted: Readonly<Record<number, readonly string[]>> = TRUSTED_STEALTH_FACTORIES,
): boolean {
  if (!address || chainId === undefined || chainId === null) return false;
  const allowed = trusted[chainId];
  if (!allowed) return false;
  const normalized = address.toLowerCase();
  return allowed.some((f) => f.toLowerCase() === normalized);
}

/**
 * eth-infinitism Simple7702Account (EntryPoint v0.8): the delegate an `address(P')`
 * stealth payout is pointed at by EIP-7702 so it can be claimed through a sponsored
 * UserOp. viem's default `toSimple7702SmartAccount` implementation for 0.8. Same
 * `execute(address,uint256,bytes)` ABI as SimpleAccount, and its `entryPoint()` is the
 * pinned v0.8 EntryPoint.
 */
export const SIMPLE_7702_ACCOUNT = "0xe6Cae83BdE06E4c305530e199D7217f42808555B";

/**
 * Delegates a stealth EOA may sign an EIP-7702 authorization to, PER CHAIN.
 *
 * Signing an authorization gives the delegate full control of the EOA and everything
 * it holds, on that chain, so this is the same kind of trust anchor as
 * {@link TRUSTED_STEALTH_FACTORIES}: a server-served delegate is followed only into a
 * contract this build already knows. Unlisted chain, no delegate, fail closed.
 *
 * Checked 2026-12-13, read-only, on arb1.arbitrum.io, sepolia.base.org,
 * mainnet.base.org and PublicNode (1): runtime codehash
 * 0xcc7b633aef4b2543cb8f37522adf1a401f910f0f6b2430c1eecc11f401ccfcf3 on all four chains,
 * and `entryPoint()` returns the v0.8 EntryPoint (0x4337084d...5ff108) on all four
 * (the 2026-11-29 check on 1 and 8453 agreed).
 *
 * Arbitrum One (42161) launches on SimpleAccount payouts first (Riddler item 274); this
 * entry only makes an `address(P')` claim possible once Riddler switches that chain to
 * `eip7702` (item 416). Base Sepolia (84532) is the stage-0 testnet; it has no trusted
 * factory, so it never widens the legacy scan set. A chain with no delegate (137, 4663) is
 * still scanned for `address(P')` payouts, but has no sponsored claim for them.
 *
 * Robinhood Chain (4663) carries the same delegate code (checked 2026-12-23), but Riddler
 * pins it there for held moves only and refuses `eip7702` payouts on that chain, so it is
 * not a payout delegate here.
 */
export const TRUSTED_7702_DELEGATES: Readonly<Record<number, readonly string[]>> = {
  [CHAIN_IDS.ethereum]: [SIMPLE_7702_ACCOUNT],
  [CHAIN_IDS.base]: [SIMPLE_7702_ACCOUNT],
  [CHAIN_IDS.arbitrum]: [SIMPLE_7702_ACCOUNT],
  // Base Sepolia, testnet only.
  84532: [SIMPLE_7702_ACCOUNT],
};

/**
 * Delegates a held `P''` may point at for a held move (Riddler item 633): the payout pins
 * plus Gnosis (100) and Robinhood (4663), checked 2026-12-22 by Riddler-demon (7702 live,
 * Simple7702Account and EntryPoint v0.8 deployed). Separate from
 * {@link TRUSTED_7702_DELEGATES} so no payout scan widens to those chains.
 */
export const HELD_MOVE_7702_DELEGATES: Readonly<Record<number, readonly string[]>> = {
  ...TRUSTED_7702_DELEGATES,
  100: [SIMPLE_7702_ACCOUNT],
  4663: [SIMPLE_7702_ACCOUNT],
};

/** Pimlico's ERC-20 paymaster for EntryPoint v0.8; Riddler refuses quotes naming any other. */
export const PIMLICO_ERC20_PAYMASTER_V08 = "0x888888888888Ec68A58AB8094Cc1AD20Ba3D2402";

/** Where a self-pay held move may approve its fee, per chain (Riddler item 633). */
export const TRUSTED_ERC20_PAYMASTERS: Readonly<Record<number, readonly string[]>> = {
  1: [PIMLICO_ERC20_PAYMASTER_V08],
  10: [PIMLICO_ERC20_PAYMASTER_V08],
  137: [PIMLICO_ERC20_PAYMASTER_V08],
  8453: [PIMLICO_ERC20_PAYMASTER_V08],
  42161: [PIMLICO_ERC20_PAYMASTER_V08],
  100: [PIMLICO_ERC20_PAYMASTER_V08],
  4663: [PIMLICO_ERC20_PAYMASTER_V08],
  // Base Sepolia, testnet only (Riddler `HeldMove.Config` default; same runtime code as on
  // 8453, read 2026-12-24 on sepolia.base.org).
  84532: [PIMLICO_ERC20_PAYMASTER_V08],
};

/**
 * Whether a stealth EOA may delegate to `address` ON THIS CHAIN. Case-insensitive;
 * absent address, absent chain or an unlisted chain all return false.
 */
export function isTrusted7702Delegate(
  address: string | undefined | null,
  chainId: number | undefined | null,
  trusted: Readonly<Record<number, readonly string[]>> = TRUSTED_7702_DELEGATES,
): boolean {
  return isTrustedStealthFactory(address, chainId, trusted);
}

/**
 * Solver-advertised stealth destination chains narrowed to this client's
 * per-chain trusted factory allowlist. Unknown, empty, duplicated, or
 * untrusted entries never widen availability.
 */
export function effectiveStealthChains(
  advertised: readonly number[] | null | undefined,
  advertisedFactory: (chainId: number) => string | null | undefined,
  trusted: Readonly<Record<number, readonly string[]>> = TRUSTED_STEALTH_FACTORIES,
): readonly number[] {
  if (advertised == null) return [];
  return advertised.filter(
    (chainId, index) =>
      advertised.indexOf(chainId) === index &&
      isTrustedStealthFactory(advertisedFactory(chainId), chainId, trusted),
  );
}

/** Chains whose previously settled stealth payments this client can scan and claim. */
export function trustedStealthChains(
  trusted: Readonly<Record<number, readonly string[]>> = TRUSTED_STEALTH_FACTORIES,
): readonly number[] {
  return Object.entries(trusted)
    .filter(([, factories]) => factories.length > 0)
    .map(([chainId]) => Number(chainId))
    .sort((a, b) => a - b);
}
