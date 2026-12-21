# @xochi/signer

[![npm](https://img.shields.io/npm/v/@xochi/signer)](https://www.npmjs.com/package/@xochi/signer)

Network-free signing and pre-sign checks for Xochi intents, origin pulls (ERC-3009, Permit2), deposit attestations, stealth claims, ERC-4337 v0.8 UserOps and escrow hashes. Implements [SPEC.md](https://github.com/xochi-fi/xochi-sdk/blob/main/packages/spec/SPEC.md) and [ESCROW-RFC.md](https://github.com/xochi-fi/xochi-sdk/blob/main/packages/spec/ESCROW-RFC.md). These sign bytes that move real funds: follow the safety rules.

## Install

```bash
npm install @xochi/signer
```

ESM + CommonJS with types. Direct deps: `ethers` v6, `@noble/curves` ^1.9.0, `@noble/hashes` 1.8.0, `@zkpassport/poseidon2` 0.6.2.

## Usage

```ts
import {
  assertIntentMatchesRequest,
  assertPullMatchesIntent,
  signPullAuthorization,
  signXochiIntent,
} from "@xochi/signer";

const request = { wallet, fromChainId: 8453, toChainId: 10, fromToken, toToken, fromAmount };
const quote = await fetchQuote(request); // your transport

assertIntentMatchesRequest(request, quote); // the intent's values are the ones you asked for
assertPullMatchesIntent(quote, { expectedPullRecipients }); // the pull moves only that intent

const intentSignature = await signXochiIntent(quote.eip712, privateKey);
const pullSignature = await signPullAuthorization(quote.pull_authorization, privateKey, {
  permit2Spenders: expectedPullRecipients[request.fromChainId]?.permit2, // Permit2 pulls only
});
```

Checks throw on mismatch. Deposit-address routes use `verifyDepositAttestation`, `assertDepositQuoteMatchesRequest` and `recordDepositAddress`; stealth claims use `deriveStealthPrivateKey`, `assertPreparedClaimMatchesRequest` and `signUserOpHash`. A claimant holding the scanned announcement uses `verifyClaimUserOp` instead: it returns `{ok: false, reason}` rather than throwing, refuses every gap, and also binds the token, factory, owner and salt to the announcement and the signing key. See the TSDoc.

Receive-side stealth (key derivation, meta-addresses, announcement matching, EIP-7702 claims): [docs/checks.md](https://github.com/xochi-fi/xochi-sdk/blob/main/packages/signer/docs/checks.md#stealth-receive).

## Safety rules

- **Run the value checks before signing.** The signers check schema only (off-schema typed data refuses); `assertIntentMatchesRequest` and `assertPullMatchesIntent` check values.
- **Keep pins where the server can't reach** (build constant, reviewed config). Never read them, or the deposit attestation signer, from `/xochi/capabilities` ([Capabilities](https://github.com/xochi-fi/xochi-sdk/blob/main/packages/signer/docs/checks.md#capabilities)).
- **A Permit2 pull signs only against a pin**: `signPullAuthorization` needs `longTail` or `permit2Spenders`, and `signPermit2` needs `VALIDATE_SOLVER_ADDRESS` with `TEST_SOLVER_WALLET`; without one they refuse. **Never list a long-tail seller in `permit2Spenders`**: long-tail pulls sign only with `longTail`, or they skip the orderId and proceeds-floor checks.
- **`expectedPullRecipients` is the only recipient check**, and an absent pin skips it ([Pull verification](https://github.com/xochi-fi/xochi-sdk/blob/main/packages/signer/docs/checks.md#pull-verification)).
- **Quotes with an `escrow` envelope sign only through `assertEscrowQuoteMatchesRequest`, against your escrow pin** ([Escrow quotes](https://github.com/xochi-fi/xochi-sdk/blob/main/packages/signer/docs/checks.md#escrow-quotes)).
- **Firm long-tail quotes sign only after `assertLongTailFirmQuote`, against your seller pins, proceeds-token allowlist and token registry; on `atomic_sale` it recomputes the Permit2 witness `orderId` from signed and pinned values, never from a served preimage.** A long-tail Permit2 never goes through the `quote.gasless.orderId` path of `signPermit2`, which signs an opaque id ([Long-tail quotes](https://github.com/xochi-fi/xochi-sdk/blob/main/packages/signer/docs/checks.md#long-tail-quotes)).
- **`exact_output` requires `max_from_amount`**, for pulls and deposit routes alike.
- **`signERC3009` is USDC-only**; use `signPermit2` for other tokens.
- **`signUserOpHash` signs raw** (no EIP-191 prefix); only sign a hash `assertPreparedClaimMatchesRequest` or `verifyClaimUserOp` recomputed.
- **A `fullBalance: true` claim is verified by `verifyFullBalanceClaimUserOp` / `verifyFullBalanceEip7702ClaimUserOp` (or `fullBalance` on `assertPreparedClaimMatchesRequest`), with the live balance your client read itself, never a served one; a full sweep (`action: "sweep"`) signs its proof only through `signClaimSweepProof` and its op only after `verifySweepUserOp` passed against your own balance reads. The server picks the tokens: a passing sweep moves every listed token in full, not necessarily everything the account holds** (Riddler item 535; TSDoc in `claim-verify.ts`).
- **StealthSweeper claims sign only through `signSweep3009` / `signSweepPermit`, which refuse any sweeper outside `TRUSTED_STEALTH_SWEEPERS` (empty: nothing is deployed, so every call refuses). Pass the recipient, fee and hook your UI showed and your own fee cap, never the quote's (the fee is also capped at `MAX_SWEEP_FEE_BPS`, 5% of the amount); the wallet shows only an opaque nonce for `sweep3009`** ([StealthSweeper claims](https://github.com/xochi-fi/xochi-sdk/blob/main/packages/signer/docs/checks.md#stealthsweeper-claims)).
- **Deposit routes verify against your pinned attestation signer and a store you supply** ([Deposit-address routes](https://github.com/xochi-fi/xochi-sdk/blob/main/packages/signer/docs/checks.md#deposit-address-routes)).
- **Stealth identity: create from `generateStealthMasterSecret()` and `deriveStealthIdentityV2`, never from a wallet signature; `deriveStealthKeys` is legacy, read-only for existing payments. Keep the master secret sealed (`sealStealthSeed`) under a passkey and a recovery code** ([Stealth identity v2](https://github.com/xochi-fi/xochi-sdk/blob/main/packages/signer/docs/checks.md#stealth-identity-v2)).
- **Passkey recipients: confirm a new passkey's PRF with a second ceremony, and refuse one whose derived address differs from the one you recorded** (both checks are the caller's; passkey claims stay default-off until the spec's host and CSP gate is met; [Passkey recipients](https://github.com/xochi-fi/xochi-sdk/blob/main/packages/signer/docs/checks.md#passkey-recipients)).

Details for each rule: [docs/checks.md](https://github.com/xochi-fi/xochi-sdk/blob/main/packages/signer/docs/checks.md).

Changes: [CHANGELOG.md](https://github.com/xochi-fi/xochi-sdk/blob/main/packages/signer/CHANGELOG.md).

## License

MIT
