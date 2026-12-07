# @xochi/provider

[![npm](https://img.shields.io/npm/v/@xochi/provider)](https://www.npmjs.com/package/@xochi/provider)

Signing for compliance-data providers in [ERC-8262](https://github.com/xochi-fi/ERC-8262). A
provider signs the risk signals it produced; the signed circuits (`COMPLIANCE_SIGNED` 0x07,
`RISK_SCORE_SIGNED` 0x08, `COMPLIANCE_MULTI_SIGNED` 0x09) verify that secp256k1 signature
in-circuit, and the Oracle accepts only registered `signer_pubkey_hash` values. It also signs
EIP-712 credential-root publications for `publishCredentialRoot`. Nothing here moves funds: taker
signing is [`@xochi/signer`](https://github.com/xochi-fi/xochi-sdk/tree/main/packages/signer#readme),
proving is [`@xochi/sdk`](https://github.com/xochi-fi/xochi-sdk/tree/main/packages/sdk#readme)
([signed proofs](https://github.com/xochi-fi/xochi-sdk/blob/main/packages/sdk/docs/signed-proofs.md)).

## Install

```bash
npm install @xochi/provider @aztec-foundation/bb.js viem
```

`viem@^2.55.0` is a peer dependency; `@aztec-foundation/bb.js` provides the `Barretenberg` instance used for
Pedersen hashing. `pkcs11js@^2.1.7` is an optional peer dependency (a native addon), needed only by
`openPkcs11Signer`. ESM-only (`require()` works on Node 22.12+).

Production custody is `DigestSigner`: the package builds and validates each 32-byte protocol digest
and passes only that digest to `signDigest`. One object is one stable key identity (rotation
creates a new object), exposing copied 32-byte `publicKeyX` / `publicKeyY` and returning canonical
low-S 64-byte `r || s`. The adapter owns custody I/O, timeout, cancellation, retry, DER decoding
and low-S normalization; its failures propagate. The package verifies the signature against one
copied identity snapshot and derives the recovery bit. The key behind a `DigestSigner` signs any
32 bytes: dedicate it to provider signing. `label` is a non-secret diagnostic identifier; keep
secrets out of it.

`PrivateKeyLoader`, `RawPrivateKeyLoader`, `HexPrivateKeyLoader` and `loadLocalSigner` are the
extractable-key path for tests and development only; never load a production key through them (the
reference daemon refuses one unless `SIGNER_DEV_RAW_KEY=1`). `loadPrivateKey()` returns a fresh
32-byte array whose ownership passes to `loadLocalSigner`; `destroy()` wipes the signer's copy, not
immutable strings or copies callers or loaders retain.

## HSM custody (PKCS#11)

```typescript
import { openPkcs11Signer } from "@xochi/provider";

const signer = await openPkcs11Signer({
  modulePath: "/usr/lib/softhsm/libsofthsm2.so", // vendor PKCS#11 module
  tokenLabel: "xochi",
  pin, // from a secret file or manager; never logged
  keyLabel: "provider-2026", // or keyId: "01" (CKA_ID, hex)
  label: "provider-2026", // non-secret DigestSigner.label
});
try {
  // Use `signer` wherever a DigestSigner is accepted.
} finally {
  signer.destroy(); // closes the session; the last signer on a module finalizes it
}
```

The adapter signs with `CKM_ECDSA` over the 32-byte digest, decodes fixed-width `r || s` (or DER),
normalizes to low-S, and every signature then passes `validatedSignDigest` (low-S, verification
against the public key object, recovery bit). It refuses a key that is not secp256k1, lacks
`CKA_SIGN`, is extractable or not sensitive, or (unless `allowImportedKey: true`) was not
generated on the device, and signs a fixed self-test digest at open so a mismatched key pair fails
there. Options are validated by `Pkcs11SignerOptionsSchema` (zod); errors name fields, never the
PIN. Calls are synchronous on one session per signer; concurrent `signDigest` calls serialize.

A lost session (token reset, network-HSM failover, logout, `CKR_SESSION_HANDLE_INVALID` and kin)
is recovered once per call: the signer opens and logs in a new session, re-vets the key, and
accepts it only with the public key it opened with; a replaced key is refused. Reopens are
throttled (`reopenMinIntervalMs`, default 1000). `checkHealth()` (`HealthCheckedDigestSigner`)
runs the same recovery without signing and rejects while the key is unreachable. The PIN stays in
memory for the signer's lifetime so it can log in again.

PKCS#11 login is per process and token, so a second signer on a token this process is already
logged in to gets no PIN check from the token. The adapter keeps a keyed hash of the PIN each login
used and refuses a second signer whose PIN differs, or a token that another component of the
process logged in to. Chain and Oracle binding are in the signed request, never in the signer: one key
can serve Base Sepolia (`84532`) and Ethereum Sepolia (`11155111`) Oracles alike. CI runs the
adapter against SoftHSM.

## Signed signals (0x07 / 0x08)

```typescript
import { Barretenberg } from "@aztec-foundation/bb.js";
import { RawPrivateKeyLoader, loadLocalSigner, signSignals } from "@xochi/provider";

const api = await Barretenberg.new();
const signer = await loadLocalSigner(new RawPrivateKeyLoader(privateKeyBytes, "provider-1"));

try {
  const signed = await signSignals(api, signer, {
    proofType: 0x07, // 0x07 COMPLIANCE_SIGNED or 0x08 RISK_SCORE_SIGNED
    chainId: 1n, // EVM chain ID of the consuming Oracle
    oracleAddress: BigInt("0x..."), // address of the consuming Oracle (uint160 Field)
    providerSetHash: BigInt("0x..."),
    signals: [25n, 0n, 0n, 0n, 0n, 0n, 0n, 0n], // length 8, zero-pad inactive
    weights: [100n, 0n, 0n, 0n, 0n, 0n, 0n, 0n],
    timestamp: BigInt(Math.floor(Date.now() / 1000)), // proof must reach Oracle within 1 h
    submitter: BigInt(account.address),
  });
  // Use `signed` as the SDK's `signedBundle`.
} finally {
  signer.destroy();
  await api.destroy();
}
```

Pass `signed` as `signedBundle` to `@xochi/sdk`'s `proveComplianceSigned` / `proveRiskScoreSigned`
with the same `chainId`, `oracleAddress`, signals, weights, timestamp and submitter.
`formatSignSignalsResult` renders it as `0x` hex.

## M-of-N slots (0x09)

Each active signer (up to `MAX_PROVIDERS_MULTI` = 5) signs a digest for its own slot:

```typescript
import { signSlotPayload } from "@xochi/provider";

const shared = {
  chainId: 1n,
  oracleAddress: BigInt("0x..."),
  jurisdictionId: 1, // US -> floor on M = 2
  providerSetHash: BigInt("0x..."),
  configHash: BigInt("0x..."),
  signals: [25n, 0n, 0n, 0n, 0n, 0n, 0n, 0n],
  weights: [100n, 0n, 0n, 0n, 0n, 0n, 0n, 0n],
  timestamp: BigInt(Math.floor(Date.now() / 1000)),
  submitter: BigInt(account.address),
};

const slotA = await signSlotPayload(api, keyA, { ...shared, slotIndex: 0 });
const slotB = await signSlotPayload(api, keyB, { ...shared, slotIndex: 1 });
```

Put each result in `proveComplianceMultiSigned`'s `slots` at the index it was signed for (`null` for
inactive). M must meet `@xochi/sdk`'s `MIN_MULTI_PROVIDER_THRESHOLDS` for the jurisdiction
([floors](https://github.com/xochi-fi/xochi-sdk/blob/main/packages/sdk/docs/signed-proofs.md#m-of-n-multi-provider-proofs-0x09)).

## Credential roots

```typescript
import { signCredentialRoot } from "@xochi/provider";

const { signature, signer: signerAddress } = await signCredentialRoot(signer, {
  chainId: 8453n,
  oracleAddress: "0x...",
  providerId: 1n,
  root: "0x<64 hex>",
  cid: "ipfs://...",
  notBefore: 1790000000n,
  notAfter: 1790003600n,
});
// Register `signerAddress` via setCredentialSigner(providerId, signerAddress);
// a separate publisher EOA submits:
await oracle.publishCredentialRoot(1n, root, cid, notBefore, notAfter, signature);
```

`credentialRootDigest`, `credentialRootRequestDigest`, `hashPublication`, `buildDomainSeparator`
and `cidHash` are exported for verification. `signCredentialRoot` is asynchronous because
`signDigest` may call remote custody.

`signCredentialRootOnce(signer, ledger, request)` signs each publication digest at most once per
`CredentialRootLedger`: it reserves the digest durably before custody signs and throws
`CredentialRootReplayError` for a repeat, also across restarts. It refuses a window whose
`notAfter` is not in the future (`CredentialRootWindowExpiredError`; `options.now` sets the clock).
A custody failure releases the reservation and propagates unchanged; every ledger failure (reserve,
commit, release) throws `CredentialRootLedgerError` with its `stage`. A commit failure keeps the
reservation and releases no signature. A new window is a new digest.

`FileCredentialRootLedger.open(dir)` is the local-filesystem ledger: one `<digest>.json` per
digest, written in full to an fsynced temporary file and then hard-linked (reserve) or renamed
(commit) into place, with the directory fsynced; owner-only directory; not for network
filesystems. A crash leaves at most an orphaned temporary file, never a partial record; a record
that is empty, truncated or invalid anyway is refused as `CredentialRootLedgerCorruptError` (it
still blocks its digest; never reclaimed). `prune(now)` deletes records whose `notAfter` has passed
(those windows can no longer be signed) and orphaned temporary files, and reports corrupt records;
run it periodically to bound the directory to the windows still open.

## Rules

- A signature is valid for one proof type: `proofType` must be 0x07 or 0x08, and each type (and 0x09
  slots) has its own domain tag.
- `chainId` and `oracleAddress` are signed; they must equal the consuming Oracle's, or the proof
  fails.
- A 0x09 signature is bound to its `slotIndex`; it does not verify in another slot.
- `submitter` is signed and must be the account that submits the proof.
- The signed `timestamp` must be within `MAX_PROOF_AGE` when the proof reaches the Oracle
  ([proof timestamps](https://github.com/xochi-fi/xochi-sdk/blob/main/packages/sdk/README.md#proof-timestamps)).
- The local signer uses deterministic RFC 6979 signing; a generic KMS/HSM `DigestSigner` may
  return a different valid low-S signature for the same digest, so identical retry bytes depend on
  the replay record below. `signCredentialRoot` has no replay ledger; `signCredentialRootOnce`
  refuses repeats through a `CredentialRootLedger`.
- `signSignalsWithReplayProtection` / `signSlotPayloadWithReplayProtection` return the retained
  bundle while a matching `ReplayDb` record exists, including under concurrent attempts.
  `ReplayDb.recordCanonical` must atomically retain and return one winner across every process
  sharing the storage (a process-local lock is insufficient); `inserted` is true only when that
  call's candidate became the retained row. Storage must persist across restarts and retain records
  for the full proof-validity window. Rows returned by storage are copied and validated (fixed-length
  fields, low-S signature against the captured signer and payload, signer commitment, and an
  `inserted` winner's equality to the candidate); corrupt rows fail closed. A storage failure after
  custody signing returns no bundle, and a later attempt may invoke custody again.

## Registering the signer

`computeSignerPubkeyHash(api, signer.publicKeyX, signer.publicKeyY)` gives the
`signer_pubkey_hash`. Register it once with `oracle.registerSignerPubkeyHash(hash, providerId)`
(`@xochi/sdk`); one registration covers 0x07, 0x08 and 0x09.

## Signing daemon

Reference HTTP daemon, shipped as source in the repo, not in this tarball:
[daemon/README.md](https://github.com/xochi-fi/xochi-sdk/blob/main/packages/provider/daemon/README.md).

Changes: [CHANGELOG.md](https://github.com/xochi-fi/xochi-sdk/blob/main/packages/provider/CHANGELOG.md).

## License

MIT
