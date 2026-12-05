# ERC-8262 provider signing daemon (reference)

An HTTP daemon around [`@xochi/provider`](../README.md)'s signers, shipped as source. It signs
through a PKCS#11 token (`openPkcs11Signer`: only 32-byte digests reach the HSM; SoftHSM in CI) and
refuses credential-root replays through a persistent ledger. The raw-hex key
(`SIGNER_PRIVATE_KEY_HEX`) is development-only: it needs `SIGNER_DEV_RAW_KEY=1` and a loopback
bind. Production
services also replace `MemoryReplayDb` with a persistent store and `makeAuditSink` with a
tamper-evident log, and run behind mTLS. Workers cannot reach an HSM, so gateway signing runs here.

## Endpoints

| Method | Path                    | Credential      | Purpose                                                        |
| ------ | ----------------------- | --------------- | -------------------------------------------------------------- |
| GET    | `/healthz`              | none            | `200` while the signer can sign; `503` while it cannot         |
| GET    | `/pubkey-hash`          | any             | `signer_pubkey_hash` for `registerSignerPubkeyHash`            |
| POST   | `/sign`                 | signals         | Sign a 0x07 / 0x08 bundle                                      |
| POST   | `/sign-multi`           | signals         | Sign ONE slot of a 0x09 bundle                                 |
| POST   | `/sign-credential-root` | credential-root | Sign a `CredentialRootPublication` for `publishCredentialRoot` |

`/sign` body (responses mirror `signSignals`, as `0x` hex):

```json
{
  "proofType": 8,
  "chainId": 8453,
  "oracleAddress": "0x<40 hex>",
  "providerSetHash": "0x14b6becf...",
  "signals": [25, 0, 0, 0, 0, 0, 0, 0],
  "weights": [100, 0, 0, 0, 0, 0, 0, 0],
  "timestamp": "1790000000",
  "submitter": "0x000000000000000000000000000000000000dEaD"
}
```

- `proofType`: `7` or `8` (number, decimal or `0x` string).
- Range checks mirror the circuits: 8 signals in `[0, 100]`, 8 weights in `[0, 10000]`, at least
  one positive, and zero-weight slots carry signal `0`; for `/sign`, active slots are contiguous
  from index 0.
- `/sign-multi` adds `slotIndex` (`[0, 4]`), `jurisdictionId` (`[0, 4]`) and `configHash`.
- `/sign-credential-root` takes `chainId`, `oracleAddress`, `providerId`, `root`, `cid`,
  `notBefore`, `notAfter` and returns `{ signature, digest, signer }`. Each publication digest is
  signed once: a repeat gets `409 REPLAY_REFUSED`, also after a restart. To re-sign the same root,
  request a new window (`notBefore` / `notAfter`).

Status: `200` signed; `400` malformed or `BODY_READ_FAILED`; `401` no credential; `403` policy
refusal or `ROUTE_NOT_PERMITTED`; `404` unknown route; `409` `REPLAY_REFUSED`; `413` body over
32 KB; `500`
`SIGN_FAILED` (custody) / `LEDGER_FAILED` (credential-root ledger storage) / `AUDIT_FAILED` /
`INTERNAL`; `503` `OVERLOADED` when the bounded Barretenberg queue is full, or (`/healthz`)
`SIGNER_UNAVAILABLE` while the signer cannot sign. 500 bodies are generic; signer labels, adapter failures, paths and backend details go only
to the private audit or operational log.

| 403 code                  | Refused when                                                               |
| ------------------------- | -------------------------------------------------------------------------- |
| `CHAIN_MISMATCH`          | `chainId` != `SIGNER_CHAIN_ID`                                             |
| `ORACLE_MISMATCH`         | `oracleAddress` != `SIGNER_ORACLE_ADDRESS`                                 |
| `TIMESTAMP_OUT_OF_WINDOW` | signal `timestamp` outside the age/skew window                             |
| `PROVIDER_MISMATCH`       | `providerId` != `SIGNER_PROVIDER_ID` (when set)                            |
| `WINDOW_EXPIRED`          | `notAfter` not in the future                                               |
| `VALIDITY_TOO_LONG`       | `notAfter` further than `SIGNER_CREDENTIAL_ROOT_MAX_VALIDITY_SECONDS` away |

## Security properties

- Signs for exactly one Oracle deployment, pinned at startup, never taken from the request. Run one
  daemon (and one credential-root ledger directory) per deployment, e.g. Base Sepolia (`84532`)
  and Ethereum Sepolia (`11155111`); the key may be shared, the pins may not.
- The PKCS#11 key must be secp256k1, `CKA_SIGN`, sensitive and non-extractable, and generated on
  the token (`SIGNER_PKCS11_ALLOW_IMPORTED_KEY=1` accepts an imported key). Startup signs a fixed
  self-test digest and refuses a public key object that does not match the private key.
  `CKM_ECDSA` results are normalized to low-S and validated (recovery bit, key match) before
  release. Calls run synchronously on one session, so signing blocks the event loop for the HSM's
  latency.
- A lost HSM session (token reset, failover, logout) is reopened and logged in again on the next
  sign or `/healthz`, at most once a second; the key must still have the public key the daemon
  started with. While it cannot sign, `/healthz` answers `503 SIGNER_UNAVAILABLE` (reason on
  stderr) and signing routes `500 SIGN_FAILED`, so an orchestrator restarts or drains it.
- The PIN file must be a regular file (not a symlink) with no group or other permission bits
  (`0600` or `0400`); startup refuses anything else. The development raw key is refused on any
  non-loopback bind, TLS and `SIGNER_ALLOW_INSECURE_BIND` notwithstanding.
- No unauthenticated mode: startup needs `SIGNER_API_KEY` or `SIGNER_CLIENT_CA`.
- Refuses a non-loopback plain-HTTP bind unless `SIGNER_ALLOW_INSECURE_BIND=1`.
- Signal and credential-root roles use separate credentials (distinct bearer keys, or disjoint mTLS
  CN lists); neither opens the other's routes. No credential-root credential disables that route.
- Every authenticated request to a signing route writes one JSONL audit line (`signed` /
  `replayed` / `rejected`) before the response; a failed write returns `500 AUDIT_FAILED`. If
  replay storage commits before that failure, the retry is the first durable event and is marked
  `replayed`. The file sink accepts only a regular file (final symlink not followed), sets mode
  `0600`, fails startup if it cannot, and waits for the stream write callback, not `fsync`; secure
  the parent directory.
- An identical `/sign` or `/sign-multi` retry returns the retained bundle's signature (audited
  `replayed`), including concurrent attempts; storage contract: [provider README "Rules"](../README.md#rules).
- `/sign-credential-root` reserves each digest in `FileCredentialRootLedger`
  (`SIGNER_CREDENTIAL_ROOT_LEDGER_DIR`, required when the route is enabled) before custody signs:
  one file per digest, written in full and fsynced, then hard-linked into place (atomic create)
  with the directory fsynced, so a crash never leaves a partial record. A custody failure
  releases the reservation; a crash between reservation and commit leaves it reserved (refused
  until removed, see "Runbooks"). The directory must be owner-only, local to the host (no NFS),
  and used by one daemon.
- Ledger failures (I/O, a corrupt record) return `500 LEDGER_FAILED` and are audited with
  `failure: "ledger"` and the failed stage (`reserve`, `commit`, `release`); custody failures are
  `500 SIGN_FAILED` with `failure: "custody"`. A commit failure means custody signed but the
  signature was withheld and the digest stays reserved.
- The ledger is pruned at startup and hourly: records whose `notAfter` has passed are deleted
  (expired windows are refused before reservation, so they guard nothing), as are temporary files
  orphaned by a crash. Live records are bounded by the request rate times
  `SIGNER_CREDENTIAL_ROOT_MAX_VALIDITY_SECONDS` (default 1 h, max 48 h). Corrupt records are kept
  and logged on every pass.
- `/pubkey-hash` validates and hashes one copied identity snapshot and returns its coordinates.
- All Barretenberg work goes through one bounded FIFO queue (64 requests including the active one;
  one instance is not concurrency-safe). Credential-root signing bypasses it; custody adapters own
  their own limits and timeouts.
- Shutdown stops intake, drains admitted handlers (including disconnected clients), then closes
  audit and custody resources; repeated `listen()` / `close()` calls share one bind / drain, and
  listening after close is refused.
- Process log lines on stderr carry the `[xochi-provider]` prefix, one escaped line each; the audit
  log is separate (`SIGNER_AUDIT_LOG`, stdout by default).

## Configuration

| Env var                                       | Required  | Default          | Description                                                                                               |
| --------------------------------------------- | --------- | ---------------- | --------------------------------------------------------------------------------------------------------- |
| `SIGNER_PKCS11_MODULE`                        | one of    | --               | Vendor PKCS#11 module path (SoftHSM: `libsofthsm2.so`)                                                    |
| `SIGNER_PKCS11_TOKEN_LABEL`                   | with HSM  | --               | Token label                                                                                               |
| `SIGNER_PKCS11_PIN_FILE`                      | with HSM  | --               | File holding the user PIN (one trailing newline ignored); `0600`/`0400`, refused if group/other bits set  |
| `SIGNER_PKCS11_KEY_LABEL`                     | with HSM  | --               | `CKA_LABEL` of the key pair (this or `SIGNER_PKCS11_KEY_ID`)                                              |
| `SIGNER_PKCS11_KEY_ID`                        | with HSM  | --               | `CKA_ID` of the key pair, hex                                                                             |
| `SIGNER_PKCS11_ALLOW_IMPORTED_KEY`            | no        | `0`              | `1` accepts a key imported into the token rather than generated on it                                     |
| `SIGNER_PRIVATE_KEY_HEX`                      | one of    | --               | Development only, loopback bind only: 32-byte secp256k1 key (hex, `0x` optional); not with PKCS#11        |
| `SIGNER_DEV_RAW_KEY`                          | with hex  | `0`              | Must be `1` for `SIGNER_PRIVATE_KEY_HEX` to load                                                          |
| `SIGNER_CHAIN_ID`                             | yes       | --               | Chain ID of the pinned Oracle (decimal)                                                                   |
| `SIGNER_ORACLE_ADDRESS`                       | yes       | --               | Address of the pinned Oracle                                                                              |
| `SIGNER_API_KEY`                              | one of    | --               | Bearer token for the signal routes                                                                        |
| `SIGNER_CLIENT_CA`                            | one of    | --               | PEM CA for client certs; enables mTLS                                                                     |
| `SIGNER_TLS_CERT`                             | with mTLS | --               | Server cert                                                                                               |
| `SIGNER_TLS_KEY`                              | with mTLS | --               | Server key                                                                                                |
| `SIGNER_CREDENTIAL_ROOT_API_KEY`              | no        | --               | Bearer token for `/sign-credential-root` (must differ; bearer mode only, refused with `SIGNER_CLIENT_CA`) |
| `SIGNER_CREDENTIAL_ROOT_CLIENT_CNS`           | no        | --               | Client-cert CNs for `/sign-credential-root` (mTLS)                                                        |
| `SIGNER_CREDENTIAL_ROOT_LEDGER_DIR`           | with root | --               | Persistent credential-root replay ledger (created `0700`); required when that route is enabled            |
| `SIGNER_SIGNALS_CLIENT_CNS`                   | no        | --               | Client-cert CN allowlist for the signal routes (mTLS)                                                     |
| `SIGNER_PROVIDER_ID`                          | no        | --               | Pin `/sign-credential-root` to one provider ID                                                            |
| `SIGNER_MAX_TIMESTAMP_AGE_SECONDS`            | no        | `300`            | Oldest accepted signal timestamp (max 86400)                                                              |
| `SIGNER_MAX_TIMESTAMP_SKEW_SECONDS`           | no        | `30`             | Furthest-future accepted signal timestamp (max 3600)                                                      |
| `SIGNER_CREDENTIAL_ROOT_MAX_VALIDITY_SECONDS` | no        | `3600`           | Longest accepted `notAfter - now` (max 172800)                                                            |
| `SIGNER_HTTP_HOST`                            | no        | `127.0.0.1`      | Bind address; non-loopback requires TLS                                                                   |
| `SIGNER_ALLOW_INSECURE_BIND`                  | no        | `0`              | `1` allows non-loopback plain HTTP (behind a TLS sidecar)                                                 |
| `SIGNER_HTTP_PORT`                            | no        | `8548`           | Listen port                                                                                               |
| `SIGNER_AUDIT_LOG`                            | no        | stdout           | JSONL audit log path                                                                                      |
| `SIGNER_PROVIDER_LABEL`                       | no        | `xochi-provider` | Non-secret signer diagnostic identifier for private audit context                                         |

## Running

Node 22.12+ type stripping. The PKCS#11 path needs the optional peer `pkcs11js` (a native addon;
installed in this repo as a dev dependency). From the repo root (builds `@xochi/provider` first),
against an HSM or SoftHSM token:

```bash
SIGNER_PKCS11_MODULE=/usr/lib/softhsm/libsofthsm2.so SIGNER_PKCS11_TOKEN_LABEL=xochi \
SIGNER_PKCS11_PIN_FILE=/run/secrets/xochi-pin SIGNER_PKCS11_KEY_LABEL=provider-2026 \
SIGNER_API_KEY=signals-key SIGNER_CREDENTIAL_ROOT_API_KEY=root-key \
SIGNER_CREDENTIAL_ROOT_LEDGER_DIR=/var/lib/xochi-provider/84532 \
SIGNER_CHAIN_ID=84532 SIGNER_ORACLE_ADDRESS=0x... \
npm run daemon -w @xochi/provider
```

For Ethereum Sepolia run a second daemon with `SIGNER_CHAIN_ID=11155111`, that deployment's
Oracle, its own port and its own ledger directory. Development without an HSM:
`SIGNER_PRIVATE_KEY_HEX=0x... SIGNER_DEV_RAW_KEY=1` in place of the `SIGNER_PKCS11_*` variables.

Provision the key on the token (non-extractable, signing only), e.g. with OpenSC's `pkcs11-tool`:

```bash
pkcs11-tool --module "$SIGNER_PKCS11_MODULE" --login --pin "$(cat "$SIGNER_PKCS11_PIN_FILE")" \
  --token-label xochi --keypairgen --key-type EC:secp256k1 --label provider-2026 --id 01 \
  --usage-sign --sensitive
```

The daemon refuses the key at startup if it is extractable or not sensitive; check with
`pkcs11-tool --list-objects`.

To deploy, copy `daemon/src/` into a project depending on `@xochi/provider` (and `pkcs11js`) and
run `node --experimental-strip-types src/index.ts`.

Then register the key on the Oracle:

```bash
curl -H "Authorization: Bearer $SIGNER_API_KEY" http://localhost:8548/pubkey-hash
cast send $ORACLE_ADDRESS "registerSignerPubkeyHash(bytes32,uint256)" $HASH $PROVIDER_ID \
  --rpc-url $RPC_URL --private-key $REGISTRAR_KEY
# credential roots: the `signer` of any /sign-credential-root response, plus the publisher EOA
cast send $ORACLE_ADDRESS "setCredentialSigner(uint256,address)" $PROVIDER_ID $SIGNER_ADDRESS \
  --rpc-url $RPC_URL --private-key $REGISTRAR_KEY
cast send $ORACLE_ADDRESS "setProviderPublisher(uint256,address)" $PROVIDER_ID $PUBLISHER \
  --rpc-url $RPC_URL --private-key $REGISTRAR_KEY
```

## Runbooks

One key signs both roles (`signer_pubkey_hash` for 0x07/0x08/0x09 and the credential-root
`signer` address). Run each step on every Oracle deployment the key is registered on (Base Sepolia
`84532`, Ethereum Sepolia `11155111`, ...); each step is per chain.

### Rotation (planned)

1. Generate the new key pair on the token under a new label and `CKA_ID` (see "Running"). Do not
   import a copy of an existing key.
2. Start a staging daemon with `SIGNER_PKCS11_KEY_LABEL` set to the new label, the same pins and
   its own ledger directory. `GET /pubkey-hash` gives the new `signerPubkeyHash`, `pubkeyX` and
   `pubkeyY`; the credential-root signer address is the last 20 bytes of
   `keccak256(pubkeyX || pubkeyY)` (`cast keccak 0x<pubkeyX><pubkeyY>`).
3. Register the new identity next to the old one:
   `registerSignerPubkeyHash(newHash, providerId)`, then
   `setCredentialSigner(providerId, newAddress)` (credential-root signatures from the old key stop
   verifying for new publications at this point).
4. Point the production daemon at the new label and restart it. Keep the ledger directory: it is
   keyed by digest, not by key, so a publication the old key signed is still refused (re-sign it
   under a new window).
5. After the old key's last signatures expire (the Oracle's 1 h `MAX_PROOF_AGE` for signal
   bundles; `notAfter` of the last credential root it signed), call
   `revokeSignerPubkeyHash(oldHash)`.
6. Destroy the old key objects on the token per the HSM's key-destruction procedure.

### Revocation (compromise or loss)

1. Stop every daemon holding the key and revoke its route credentials (bearer keys or client
   certs). Revoke the HSM user PIN or the key's access if the PIN may have leaked.
2. Call `revokeSignerPubkeyHash(compromisedHash)` immediately; proofs carrying it stop verifying.
3. Call `setCredentialSigner(providerId, newAddress)` with a freshly generated key (rotation steps
   1-2), so no new root signed by the compromised key publishes.
4. Call `revokeCredentialRoot(root)` for every root the compromised key signed that is not
   trusted. The daemon audit log (`/sign-credential-root`, outcome `signed`) and the ledger
   records (`state: "signed"`, `signer`) list them.
5. Register the new key (`registerSignerPubkeyHash`) and restart the daemons on it.

### Signer unavailable

`/healthz` answers `503 SIGNER_UNAVAILABLE` and stderr logs `health check failed: ...` when the HSM
session was lost and could not be reopened: the token is absent, the PIN changed, the key was
removed, or a different key now has the configured label (refused: "reopened a different key
pair"). Restore the token or key and the daemon recovers on its own within a second. If the key
was replaced on purpose, that is a rotation: follow "Rotation" and restart on the new label.

### Stuck reservation

A ledger record with `"state": "reserved"` means a crash between reservation and commit; that
digest is refused. No signature was released for it. Either request a new window, or, after
confirming in the audit log that no `signed` event exists for that digest, remove
`<ledger dir>/<digest without 0x>.json` with the daemon stopped.

### Corrupt record

A ledger record that is empty, truncated (no final newline) or not a valid record is refused as
corrupt: requests for that digest get `500 LEDGER_FAILED` (audit reason `... reserve failed ...
is empty` / `is truncated` / `is not JSON` / `is not a valid record`), and every prune pass logs
`credential-root ledger has N corrupt record(s)` with the digests. The daemon writes records
atomically, so this means outside interference, disk corruption or a filesystem that does not honor
fsync. It never reclaims the record. With the daemon stopped, check the audit log for a `signed`
event for that digest: if there is one, keep the signature evidence and treat the root as signed
(request a new window); otherwise remove `<ledger dir>/<digest without 0x>.json`. Also check the
disk and the directory's permissions before restarting.

Files named `.<digest>.<uuid>.tmp` are temporary writes. One older than a minute is an orphan from
a crash; prune removes it, and it never blocks a digest.
