/**
 * Long-tail proceeds-token trust: the tokens a firm long-tail quote's sale may
 * pay out in (SPEC 0.19 §2.3, `proceeds_token_unlisted`).
 *
 * A long-tail sale sells the taker's token into `min_sale_proceeds.asset_id`
 * on the origin chain. The orderId the taker signs binds that token and its
 * minimum, but a pool of the taker's token against a junk token is as genuine
 * a pool as any: a hostile venue could name a worthless token with a huge
 * minimum, and the quote would still recompute. The taker is still owed G, but
 * every refund is based on `min_sale_proceeds`, so a junk token makes the
 * refund floor worthless. This list is the trust anchor it is checked against,
 * under either execution order.
 *
 * Keyed by ORIGIN chain. Derived from this build's token registry (`TOKENS`),
 * restricted to {@link LONG_TAIL_PROCEEDS_SYMBOLS}: the venue's inventory
 * assets (the symbols Riddler quotes a sale into, its `:filling` tokens), less
 * RAXOL (fee-on-transfer: proceeds that reach the venue short of `minOut`).
 * A registry token is metadata, not a route; only these symbols are proceeds.
 * Widening the list is a reviewed change to the symbol set; a host may only
 * narrow it (`trustedProceedsTokens`).
 */

import type { ProceedsToken, ProceedsTokenPins } from "@xochi/signer";
import { SUPPORTED_CHAIN_IDS } from "./chains.js";
import { TOKENS } from "./tokens.js";

/** Inventory symbols a long-tail sale may pay out in. */
export const LONG_TAIL_PROCEEDS_SYMBOLS: readonly string[] = Object.freeze([
  "USDC",
  "USDT",
  "DAI",
  "WETH",
  "USDG",
  "PYUSD",
  "EURe",
  "EURC",
  "ZCHF",
]);

function proceedsTokens(): ProceedsTokenPins {
  const out: Record<number, readonly ProceedsToken[]> = {};
  for (const chainId of SUPPORTED_CHAIN_IDS) {
    const listed = TOKENS[chainId]
      .filter((token) => LONG_TAIL_PROCEEDS_SYMBOLS.includes(token.symbol))
      .map(({ address, decimals }) => Object.freeze({ address, decimals }));
    if (listed.length > 0) out[chainId] = Object.freeze(listed);
  }
  return Object.freeze(out);
}

/**
 * Accepted proceeds tokens by origin chain id, each with the registry's decimals: a quote's
 * `min_sale_proceeds.decimals` must equal them (`min_proceeds_invalid`), so a display of
 * the floor never takes its scale from the venue.
 */
export const TRUSTED_PROCEEDS_TOKENS: ProceedsTokenPins = proceedsTokens();

/** A host's proceeds-token narrowing: addresses per origin chain. */
export type ProceedsTokenNarrowing = Readonly<Partial<Record<number, readonly string[]>>>;

/**
 * Narrow the allowlist to caller-supplied addresses (a host's configuration):
 * a caller can drop tokens, never add one, and the decimals stay the
 * allowlist's. Undefined means "no narrowing".
 */
export function trustedProceedsTokens(
  callerTokens: ProceedsTokenNarrowing | undefined,
  trusted: ProceedsTokenPins = TRUSTED_PROCEEDS_TOKENS,
): ProceedsTokenPins {
  if (callerTokens === undefined) return trusted;
  const out: Record<number, readonly ProceedsToken[]> = {};
  for (const [key, tokens] of Object.entries(callerTokens)) {
    const chainId = Number(key);
    const allowed = trusted[chainId];
    if (!Number.isSafeInteger(chainId) || !Array.isArray(tokens) || !allowed) continue;
    const kept = allowed.filter((pinned) =>
      tokens.some(
        (token) =>
          typeof token === "string" && token.toLowerCase() === pinned.address.toLowerCase(),
      ),
    );
    if (kept.length > 0) out[chainId] = kept;
  }
  return out;
}
