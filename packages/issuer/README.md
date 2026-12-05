# @xochi/issuer

A hostable ERC-8262 credential issuer for the testnets: provider 1, the test issuer. It answers
the widget's 0x04 credential proof (`credentialProof.issuerUrl`): a holder's wallet signs a
request, and the issuer adds a KYC-basic credential for that holder to a new epoch tree, has the
root signed by the provider's signing daemon, publishes it on the Oracle and answers with the
holder's witness. Every holder that asks gets a credential: this is a test provider.

Private and never published. It runs from source under Node's type stripping, run by
ansible-riddler `roles/erc8262_issuer` (`docs/runbook-erc8262-issuer.md`, "Issuer service"). The
development issuer `packages/widget/src/test/credentialIssuer.ts` stays for the widget's own
tests; it cannot be hosted (origin from its listen address, in-process signing, memory state, no
rate limit).

## Rules

- **No signing key.** The credential signer's key stays in the `@xochi/provider` reference
  daemon (PKCS#11, SoftHSM on the testnet host). The issuer calls `POST /sign-credential-root`
  over loopback with the daemon's credential-root bearer key, then checks the answer before using
  it: the digest equals the EIP-712 digest it computed, and the signature recovers to the daemon's
  key, which must be the Oracle's `getCredentialSigner(providerId)`. The daemon's ledger signs
  each digest once and its audit log records every signature. The issuer does hold the
  publisher's key (a Foundry keystore): that account only pays gas, and the Oracle refuses a root
  without the signer's signature.
- **Wire format.** `packages/widget/src/credential/request.ts` is the contract, imported, not
  copied. A request must name `ISSUER_PUBLIC_ORIGIN` (never the listen address), this chain and
  Oracle, and an `issuedAt` within 300 s (60 s ahead) of chain time; the holder's EIP-191
  signature is checked with `verifyMessage` (smart wallets too).
- **Each nonce once.** A nonce is recorded durably (fsync) as soon as its signature verifies,
  before anything else, and kept until its request is stale. A replay gets `409`, also after a
  restart.
- **Rate limits.** Per client IP (before the body is read), per holder and global (both after the
  signature verifies), sliding windows in memory. Every accepted request costs a publish, so the
  global budget bounds gas.
- **Same tree as the timer.** `src/tree.ts` builds the per-epoch tree exactly as ERC-8262
  `scripts/credential-tree.ts` does (epoch leaf at index `2^20 - 1`, absent subtrees `0`), held to
  it by `test/credential-tree-vector.test.ts` (shared vector plus a live run of ERC-8262's script).
  The issuer's epochs are milliseconds, the timer's seconds, so their roots never collide.
- **Fails closed on state.** A state file that does not parse, or that belongs to another
  provider, chain or Oracle, stops startup; the issuer never starts over with an empty nonce set.
- **Logs.** One JSON object per line on stdout. Holders and client IPs appear only as
  `holderRef` / `ipRef` (HMAC-SHA256 under `issuer/log-salt`, 12 hex digits); request bodies,
  signatures, paths and secrets never. Roots and transaction hashes are public and are logged.

## Endpoints

| Method  | Path           | Answer                                                                                                                                                                                                                             |
| ------- | -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET     | `/healthz`     | `200` when it can issue, else `503`; `{ status, checks, chainId, providerId, publisher, credentialSigner }`. Checks: RPC chain, daemon health, daemon key = Oracle signer, publisher = Oracle publisher with balance. Cached 10 s. |
| POST    | `/credentials` | `200` the `IssuedCredentialResponse`; errors are `{ "error": "<reason>" }`                                                                                                                                                         |
| OPTIONS | `/credentials` | CORS preflight, `204`, for `ISSUER_CORS_ORIGINS` only                                                                                                                                                                              |

| Status | `error`                                                                                                                                                                  |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 400    | `malformed credential request`, `body is not JSON`                                                                                                                       |
| 403    | `request is for another issuer`, `request is for another deployment`, `request is stale or from the future`, `signature does not match the holder`, `origin not allowed` |
| 409    | `nonce already used`                                                                                                                                                     |
| 413    | `request too large` (16 KB)                                                                                                                                              |
| 429    | `rate limited`, with `Retry-After`                                                                                                                                       |
| 500    | `issuing failed` (cause in the log, `issue_failed`)                                                                                                                      |
| 503    | `issuer is busy` (queue full), `issuer is full` (`ISSUER_MAX_HOLDERS`), `issuer unavailable` (daemon key is not the Oracle's signer)                                     |

## Configuration

Validated with zod at startup. The deployment always comes from `@xochi/sdk`'s vendored
`PUBLISHED_DEPLOYMENTS` (`getDeployment(chainId)`); `ISSUER_DEPLOYMENT_FILE`, when set, must equal
it value for value.

| Env                                     | Default                 | Meaning                                                                                                  |
| --------------------------------------- | ----------------------- | -------------------------------------------------------------------------------------------------------- |
| `ISSUER_PUBLIC_ORIGIN`                  | required                | The only `issuer` accepted, e.g. `https://issuer-stg.xochi.fi`; https, or http on loopback               |
| `ISSUER_CORS_ORIGINS`                   | none                    | Comma-separated browser origins, e.g. `https://widget-stg.xochi.fi`; others get `403`                    |
| `ISSUER_HTTP_HOST` / `ISSUER_HTTP_PORT` | `127.0.0.1` / `8080`    | Listen address                                                                                           |
| `ISSUER_CHAIN_ID`                       | required                | A chain `@xochi/sdk` publishes (84532, 11155111)                                                         |
| `ISSUER_RPC_URL`                        | required                | JSON-RPC for that chain                                                                                  |
| `ISSUER_DEPLOYMENT_FILE`                | the published one       | ERC-8262 `deployments/<chainId>.json`; must equal the published copy                                     |
| `ISSUER_ALLOW_UNPUBLISHED_DEPLOYMENT`   | `0`                     | `1` accepts a differing file, only with a loopback RPC (local anvil)                                     |
| `ISSUER_PROVIDER_ID`                    | required                | Provider whose roots it publishes; must be in the deployment                                             |
| `ISSUER_SIGNER_DAEMON_URL`              | required                | The chain's daemon; loopback http only                                                                   |
| `ISSUER_SIGNER_ROOT_API_KEY_FILE`       | required                | File with the daemon's `SIGNER_CREDENTIAL_ROOT_API_KEY`                                                  |
| `ISSUER_PUBLISHER_KEYSTORE`             | required                | Foundry keystore of the provider's publisher                                                             |
| `ISSUER_PUBLISHER_PASSWORD_FILE`        | required                | Its password file                                                                                        |
| `ISSUER_STATE_DIR`                      | required                | Durable state (below); the role mounts host `state/`                                                     |
| `ISSUER_BASE_ISSUANCE_FILE`             | `<state>/issuance.json` | Operator holders (ERC-8262 issuance format); missing means none                                          |
| `ISSUER_CLIENT_IP_HEADER`               | socket peer             | Header the TLS terminator sets, e.g. `cf-connecting-ip` behind Cloudflare                                |
| `ISSUER_CREDENTIAL_LIFETIME_SECONDS`    | `2592000` (30 d)        | Credential expiry from issuance (chain time)                                                             |
| `ISSUER_SIGNING_WINDOW_SECONDS`         | `1800`                  | `notAfter - now` of each publication; at most the daemon's `SIGNER_CREDENTIAL_ROOT_MAX_VALIDITY_SECONDS` |
| `ISSUER_RATE_WINDOW_SECONDS`            | `3600`                  | Window of every rate limit                                                                               |
| `ISSUER_RATE_LIMIT_PER_IP`              | `20`                    | Requests per IP per window                                                                               |
| `ISSUER_RATE_LIMIT_PER_HOLDER`          | `6`                     | Signed requests per holder per window                                                                    |
| `ISSUER_RATE_LIMIT_GLOBAL`              | `120`                   | Signed requests (publishes) per window                                                                   |
| `ISSUER_MAX_HOLDERS`                    | `4096`                  | Credentials in one tree                                                                                  |
| `ISSUER_MAX_PENDING`                    | `16`                    | Queued requests before `503`                                                                             |

## State and the refresh timer

Under `<ISSUER_STATE_DIR>/issuer/` (0700; files 0600, written atomically: temp file, fsync,
rename, directory fsync):

| File            | Contents                                                                                                  |
| --------------- | --------------------------------------------------------------------------------------------------------- |
| `holders.json`  | Issued credentials (holder, type, attribute, expiry), last epoch and last publication (root, cid, tx)     |
| `nonces.json`   | Spent nonces until stale                                                                                  |
| `issuance.json` | Merged issuance in ERC-8262 `credential-tree.ts` format: operator holders, then issued, unexpired holders |
| `log-salt`      | HMAC key for log references                                                                               |

The refresh timer keeps every holder's credential provable between requests: it runs ERC-8262
`credential-tree.ts` on `issuer/issuance.json` (not the operator file, which the role rewrites on
each run) for a new epoch, has the daemon sign and publishes it with `publish-credential-root.sh`.
The issuer rewrites the file at startup and after each publication. A holder's newest witness is
in the timer's `trees/tree-<epoch>.json` or from a new `POST /credentials`.

## Deploy

The role starts it in the network namespace of the chain's daemon (`network_mode:
container:erc8262-signer-84532`), so the daemon stays bound to `127.0.0.1:8548`, with cwd the
xochi-sdk checkout:

```bash
node --experimental-strip-types packages/issuer/src/main.ts
```

The checkout needs `@xochi/sdk` and `@xochi/provider` built and the issuer's dependencies
installed (in the role's Dockerfile, after its provider build):

```bash
npm ci --no-audit --no-fund --ignore-scripts --include-workspace-root \
  -w @xochi/sdk -w @xochi/provider -w @xochi/issuer
npm run build -w @xochi/sdk && npm run build -w @xochi/provider
```

Or use the standalone image (Node 22 pinned by digest, uid 10030, read-only rootfs friendly):

```bash
docker build -f packages/issuer/Dockerfile -t xochi-issuer .
```

`SIGTERM` stops intake, finishes the request in flight and exits.

## Tests

```bash
npm test -w @xochi/issuer          # config, state, keystore, rate limits, tree parity
npm run test:anvil -w @xochi/issuer
```

`test:anvil` runs everything for real: ERC-8262 deployed by its own scripts on anvil (84532), a
SoftHSM token provisioned with `softhsm2-util` and `pkcs11-tool`, the reference daemon and this
service as separate processes, and the widget's `requestCredential` / `proveCredential` (bb.js) /
`submitCredential`. It covers origin binding, replay across a restart, rate limits, CORS, the
log redaction, and the timer's path (ERC-8262 `credential-tree.ts` on the exported issuance,
signed by the daemon, published by `PublishCredentialRoot.s.sol`, proved by the holder). It
needs anvil, forge, cast, SoftHSM, OpenSC and an ERC-8262 checkout with `credential-tree.ts`
(beside the repo or `ERC_8262_PATH`); it skips locally without them and fails in CI (job
`issuer`). `npm run generate:tree-vector` rewrites the shared vector from ERC-8262's script.
