/**
 * Origin-pull recipient trust: who an origin pull may name, PER ORIGIN CHAIN
 * AND METHOD. The ERC-3009 `to` collects the funds; the Permit2 `spender` is
 * authorized to pull them and picks the destination at call time.
 *
 * The venue advertises its matrix (`/xochi/capabilities` `pull_recipients`),
 * but an advertisement arrives over the same channel as the quote it would
 * vouch for. This list is the trust anchor a served pull is held to, in the
 * same shape of role as `TRUSTED_STEALTH_FACTORIES`: follow the venue, but only
 * into an address this build already knows. Never populated from a response.
 *
 * Keyed by chain AND method because the deployment is: each chain's XochiPull
 * USDC proxy is a different address (the token enters its CREATE2 initcode),
 * and the XochiPullPermit2 proxy exists only on the chains it was deployed on.
 * A flat list would accept an address legitimate on one chain as authorization
 * on another, including a counterfactual address nobody has deployed yet.
 *
 * Sources (Riddler production, reviewed 2026-12-14): Riddler
 * `docs/guides/deployment/XOCHIPULL_DEPLOYMENTS.md` (the proxies and the
 * `settlementWallet`, on-chain re-verified there 2026-09-24),
 * ansible-riddler `host_vars/riddler-axol/70-xochi.yml` (both pull contracts
 * enabled), and `Raxol.Payments.Xochi.PullContracts`, which mirrors the same
 * record. The solver wallet is listed on every chain for the methods the venue
 * serves there: Riddler names it whenever no proxy is configured for the chain
 * (Arc, Gnosis, ERC-3009 on Robinhood) and as the fallback when a proxy is
 * marked unverified. The pre-2026-08-19 solver wallet `0x97D4...d80b` was swept
 * and its key is public: it never belongs here.
 *
 * A method absent for a chain is refused on that chain, as is a chain absent
 * altogether. ROTATION: ship a build listing the incoming address beside the
 * current one, let the venue rotate, then drop the outgoing one.
 */

import { CHAIN_IDS, SUPPORTED_CHAIN_IDS } from "./chains.js";

/** Accepted recipients for one origin chain. A method left out is refused. */
export interface PullRecipientMethods {
  readonly erc3009?: readonly string[];
  readonly permit2?: readonly string[];
}

/** Riddler's solver and settlement wallet (rotated 2026-08-19). */
export const RIDDLER_SOLVER_WALLET = "0x8d7d8AcfC25E999273394F7Ab44C239806724e2B";

/** The XochiPullPermit2 proxy: one CREATE2 address on every chain it is deployed on. */
export const XOCHI_PULL_PERMIT2 = "0xE9B020941015e428876f60C1979B3fc2A38a2f53";

/** XochiPull USDC (ERC-3009) proxies by chain. */
export const XOCHI_PULL_USDC: Readonly<Partial<Record<number, string>>> = Object.freeze({
  [CHAIN_IDS.ethereum]: "0xC955fE2d64fe40e7208e9Daf33acEC3b0f577025",
  [CHAIN_IDS.optimism]: "0xB5eE8694E4b3F0bC19fb73612cbE16Dc0ddfBa89",
  [CHAIN_IDS.polygon]: "0xaA7D2343Ef76Fd8594Ad836E682Dd270C700c528",
  [CHAIN_IDS.base]: "0xaA8FDA73906293A0A3Cd8e057Db97670944A46F8",
  [CHAIN_IDS.arbitrum]: "0x0A00b656e2363eDa59055b285A1ba025c335D7C0",
});

function methods(erc3009: string[] | null, permit2: string[] | null): PullRecipientMethods {
  return Object.freeze({
    ...(erc3009 ? { erc3009: Object.freeze(erc3009) } : {}),
    ...(permit2 ? { permit2: Object.freeze(permit2) } : {}),
  });
}

/** Both methods through the chain's verified proxies, the solver wallet as fallback. */
function proxied(chainId: number): PullRecipientMethods {
  return methods(
    [XOCHI_PULL_USDC[chainId]!, RIDDLER_SOLVER_WALLET],
    [XOCHI_PULL_PERMIT2, RIDDLER_SOLVER_WALLET],
  );
}

export const TRUSTED_PULL_RECIPIENTS: Readonly<Record<number, PullRecipientMethods>> =
  Object.freeze({
    [CHAIN_IDS.ethereum]: proxied(CHAIN_IDS.ethereum),
    [CHAIN_IDS.optimism]: proxied(CHAIN_IDS.optimism),
    [CHAIN_IDS.polygon]: proxied(CHAIN_IDS.polygon),
    [CHAIN_IDS.base]: proxied(CHAIN_IDS.base),
    [CHAIN_IDS.arbitrum]: proxied(CHAIN_IDS.arbitrum),
    // USDG and RAXOL: Permit2 only (no ERC-3009 USDC on Robinhood).
    [CHAIN_IDS.robinhood]: methods(null, [XOCHI_PULL_PERMIT2, RIDDLER_SOLVER_WALLET]),
    // USDC (ERC-3009) and EURC (Permit2). No pull proxy on Arc.
    [CHAIN_IDS.arc]: methods([RIDDLER_SOLVER_WALLET], [RIDDLER_SOLVER_WALLET]),
    // EURe: Permit2 only. No pull proxy on Gnosis.
    [CHAIN_IDS.gnosis]: methods(null, [RIDDLER_SOLVER_WALLET]),
  });

/**
 * A host's narrowing of {@link TRUSTED_PULL_RECIPIENTS}. A list keeps only the
 * trusted addresses it names, so an address the trusted list does not hold is
 * dropped, never added; an empty list refuses that method. An omitted list
 * leaves the trusted one as it is. `erc3009ByChain` replaces `erc3009` for the
 * chains it names.
 */
export interface PullRecipientNarrowing {
  erc3009?: readonly string[];
  erc3009ByChain?: Readonly<Partial<Record<number, readonly string[]>>>;
  permit2?: readonly string[];
}

function narrow(
  trusted: readonly string[] | undefined,
  host: readonly string[] | undefined,
): readonly string[] | undefined {
  if (!trusted || host === undefined) return trusted;
  const kept = new Set(host.map((address) => address.trim().toLowerCase()));
  const out = trusted.filter((address) => kept.has(address.toLowerCase()));
  return out.length > 0 ? Object.freeze(out) : undefined;
}

/**
 * The pull-recipient pin a host hands the trade machine
 * (`MachineConfig.pullRecipients`): {@link TRUSTED_PULL_RECIPIENTS} narrowed by
 * `host`, with an entry for every supported chain so none is left unchecked.
 * Structurally `PinnedPullRecipients` in `@xochi/signer`, whose
 * `assertPullMatchesIntent` refuses a chain entry missing the method served.
 */
export function trustedPullRecipients(
  host: PullRecipientNarrowing = {},
): Readonly<Record<number, PullRecipientMethods>> {
  // Only ever the module's own frozen table: no caller can supply another.
  const trusted = TRUSTED_PULL_RECIPIENTS;
  const chains = new Set<number>([...SUPPORTED_CHAIN_IDS, ...Object.keys(trusted).map(Number)]);
  const out: Record<number, PullRecipientMethods> = {};
  for (const chainId of chains) {
    const pinned = Object.prototype.hasOwnProperty.call(trusted, chainId)
      ? trusted[chainId]
      : undefined;
    const erc3009 = narrow(pinned?.erc3009, host.erc3009ByChain?.[chainId] ?? host.erc3009);
    const permit2 = narrow(pinned?.permit2, host.permit2);
    out[chainId] = Object.freeze({
      ...(erc3009 ? { erc3009 } : {}),
      ...(permit2 ? { permit2 } : {}),
    });
  }
  return Object.freeze(out);
}
