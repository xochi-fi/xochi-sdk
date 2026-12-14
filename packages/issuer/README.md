# @xochi/issuer

A hostable ERC-8262 credential issuer for the testnets: provider 1, the test issuer. It answers
the widget's 0x04 credential proof (`credentialProof.issuerUrl`): a holder's wallet signs a
request, and the issuer adds a test credential for that holder to a new epoch tree, has the root
signed by the provider's signing daemon, publishes it on the Oracle and answers with the holder's
witness. Every holder that asks gets a credential, with no KYC: this is a test provider.

It also answers the widget's 0x09 compliance proof (`COMPLIANCE_MULTI_SIGNED`, "Compliance (2
of 3 providers)" for US) when signal providers are configured: the wallet signs a request naming
the jurisdiction, and the issuer has each provider's signing daemon sign its own slot of the same
test signals for that holder, then answers with every slot that signed. The holder proves and
submits it. See "Compliance signals (0x09)".

A second instance per chain serves World ID (provider 4 on staging): it issues a credential only
to a wallet whose holder proved, through World ID, to be an Orb-verified human, at most one wallet
per human. See "World ID". Provider 4 is registered on the Oracle but outside the deployment
config, so no published deployment file lists it: see "Providers outside the config".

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
  Oracle, and an `issuedAt` within 300 s (60 s ahead) of chain time. A request with
  `format: "eip712"` carries EIP-712 typed data under the domain
  `{name: "Xochi Credential Issuer", version: "1", chainId, verifyingContract: <Oracle>}`,
  checked with `verifyTypedData`; one without `format` carries the legacy EIP-191 text,
  checked with `verifyMessage` and logged as `legacy_eip191_request`. Both accept smart wallets. The legacy
  form is accepted for one release; deploy this issuer before a widget that sends the typed
  form, since an older issuer refuses `format` as `MALFORMED`.
- **Test credentials, not KYC.** Every credential is `credentialType` 1 with `credentialAttribute`
  `TEST_CREDENTIAL_ATTRIBUTE` (`request.ts`: the field element of ASCII `XOCHI_TEST`), which the
  widget shows as a test credential. The attribute is private: the Oracle records only the public
  type, and the circuit takes types 1 to 4 (1 = KYC basic; ERC-8262 has no test type), so the
  on-chain record still reads type 1. Operator holders (`ISSUER_BASE_ISSUANCE_FILE`) keep whatever
  attribute the operator file gives them.
- **Each nonce once.** A nonce is recorded durably (fsync) as soon as its signature verifies,
  before anything else, and kept until its request is stale. A replay gets `409`, also after a
  restart.
- **Client addresses fail closed.** Behind a proxy every request comes from the proxy, so the
  issuer refuses to start with a non-loopback `ISSUER_HTTP_HOST` or `ISSUER_TRUST_PROXY=1` unless
  `ISSUER_CLIENT_IP_HEADER` is set (`cf-connecting-ip` behind Cloudflare). With the header set,
  only the header counts: a request without a valid address in it gets `400` and is never keyed
  on the proxy's address. IPv6 clients are keyed on their /64.
- **Verify before charging.** Parsing, origin and deployment binding, freshness and the signature
  run first, concurrently, outside the issuing queue. A request refused there (or a replay) spends
  only its client's small reject budget (`ISSUER_RATE_LIMIT_REJECTS_PER_IP`); once that is spent
  the client gets `429` before its body is read. Only a verified, unreplayed request spends the
  client, holder, new-holder and global budgets (all or none), so junk from any number of
  addresses cannot exhaust the budgets real holders need. Sliding windows, in memory.
- **Holder capacity.** A credential lives `ISSUER_CREDENTIAL_LIFETIME_SECONDS` (72 h: the 48 h
  root TTL plus margin; the 24 h attestation is renewed with a new credential). Each client
  address may add `ISSUER_NEW_HOLDERS_PER_IP_PER_DAY` new holders a day; renewals are not capped
  by it. Slots are reclaimed when a credential expires, or when its holder has no 0x04
  attestation on chain (`ISSUER_JURISDICTION_IDS`) `ISSUER_PROOF_GRACE_SECONDS` after issuance
  (checked a few holders per issuance, more when full; a holder found proved is kept until
  expiry). When the tree is still full a new holder gets `503 issuer is full`, `/healthz` turns
  `503` with `checks.capacity: "full"`, and `/metrics` counts the refusal.
- **Monotonic chain time.** Freshness and nonce pruning use the highest chain time ever seen
  (persisted with the nonces), so a lagging, load-balanced RPC cannot make a pruned nonce's
  request fresh again.
- **Publishes confirmed on chain.** A send that fails with a nonce race (`nonce too low`, `already
known`, ...) or loses its answer (HTTP error, timeout) is not retried blindly: the issuer waits
  for the root on the Oracle and, if it is there, answers with the transaction that emitted its
  `CredentialRootPublished`. Only a root that never appears is sent again, once. A reverted send
  whose root is on chain (an earlier send landed) also counts as published. A landed send is read
  back at its receipt's block: a load-balanced public RPC can route that read to a node that lags,
  so it is read up to 5 times over 10 s (`READ_BACK_DELAYS_MS`), each retry logged as
  `publish_read_back_retry` with `chainId` and `root`. When every read is stale the status-1
  receipt still counts (`publish_read_back_failed`, a warning): the publication is committed
  and the holder answered, never published again.
- **Same tree as the timer.** `src/tree.ts` builds the per-epoch tree exactly as ERC-8262
  `scripts/credential-tree.ts` does (epoch leaf at index `2^20 - 1`, absent subtrees `0`), held to
  it by `test/credential-tree-vector.test.ts` (shared vector plus a live run of ERC-8262's script).
  The issuer's epochs are milliseconds, the timer's seconds, so their roots never collide.
- **Fails closed on state.** A state file that does not parse, or that belongs to another
  provider, chain or Oracle, stops startup; the issuer never starts over with an empty nonce set.
- **Logs.** One JSON object per line on stdout. Holders and client IPs appear only as
  `holderRef` / `ipRef` (HMAC-SHA256 under `issuer/log-salt`, 12 hex digits); request bodies,
  signatures, tree indices, paths and secrets never (an index next to a `holderRef` would undo the
  pseudonym with the state files). Roots and transaction hashes are public and are logged.

## Providers outside the config

The deployment file lists only the config's providers (`providerConfig.providerIds`, 1 to 3 on
the testnets; `parseDeployment` refuses any other). A provider registered on the Oracle outside
the config issues 0x04 credentials only (World ID's provider 4: credential signer
`0xeD4d3b6F54A35a257306FEF0d0114d8c275A57A3`, publisher
`0x84c0aFCccABdeB060FB8528518305554B890AFF3` on the v4 Oracle of both chains) and is never in the
file, so `ISSUER_PROVIDER_ID` outside the config pins it from the Oracle instead
(`providerSource: "oracle"`, logged on `started`). Only a World ID instance may: a test issuer
(no personhood check) with a provider outside the config stops at startup.

- **Startup refuses** unless `getProviderPublisher(id)` and `getCredentialSigner(id)`, read at
  one block, are non-zero and equal the configured publisher (`ISSUER_PUBLISHER_KEYSTORE`) and the
  daemon's key. A read that fails (a load-balanced RPC routing it to a node behind that block) is
  made once more at a fresh block after 1 s. The daemon and the chain must answer at startup (exit 1 otherwise), unlike for a
  config provider.
- **The provider check timer** (`ISSUER_PROVIDER_CHECK_INTERVAL_SECONDS`, 60 s) reads them again.
  While they differ, every issuance is `503 UNAVAILABLE` (as a signer mismatch is), refused
  first, before the request is verified or World is asked, and again before the daemon signs
  (`issue_refused_provider_mismatch` in the log); `/healthz`
  reports `checks.oracleProvider: "mismatch"` and the log has `provider_mismatch` once; a later
  check that agrees resumes issuing (`provider_restored`). A check that cannot read the chain or
  the daemon keeps the last verdict (`provider_check_failed`).
- **Unchanged:** the deployment guard (the file must equal the published one; Oracle and chain
  come from it), and for a config provider (1 to 3) the deployment file's registration, with no
  extra startup read. Such a provider never signs 0x07 / 0x09 signals: `ISSUER_SIGNAL_DAEMONS`
  takes config providers only, and `@xochi/sdk` and the widget check config membership, not just
  presence, and never count it toward an M of N.

## Compliance signals (0x09)

`POST /compliance-signals`, on only while `ISSUER_SIGNAL_DAEMONS` names providers (else `404`).
The wire format is `request.ts` again (`ComplianceSignalsRequestSchema`,
`complianceSignalsRequestMessage`, `ComplianceSignalsResponseSchema`).

- **Same gate as 0x04.** Origin, deployment, freshness and the holder's signature are checked as
  for a credential request (the message's first line differs, so neither signature passes as the
  other); a refusal spends the reject budget. The nonce is spent durably (shared with 0x04), then
  the client's and the holder's budgets; no publication, so not the global or new-holder budget.
- **M from the jurisdiction.** M is the Oracle's floor for the request's jurisdiction
  (`JurisdictionConfig.minMultiProviderThreshold`, mirrored by `@xochi/sdk`'s
  `MIN_MULTI_PROVIDER_THRESHOLDS`: US, SG, UAE 2; EU, UK 1).
- **Every configured provider is asked**, concurrently (10 s each): `POST /sign-multi` on its own
  loopback daemon with its signals bearer key (`SIGNER_API_KEY`, never the credential-root key),
  slot `i` for the `i`-th provider by id. All slots carry the same signals, chain time as the
  timestamp, the deployment's `configHash`, and the config's canonical `providerSetHash`
  (`@xochi/sdk` `canonicalProviderSetHash`: the config's provider expansion in order, padded to
  8, slotted with the config's own 8 weights, `ISSUER_SIGNAL_CONFIG_WEIGHTS`; for the testnet
  config `0x1857...8405` with providers 1, 2, 3 that is `0x1e31...6f5b`). Startup refuses weights
  that do not hash to `configHash`, and a schema-2 deployment whose
  `providerConfig.providerSetHashes` lacks the set (its Oracle would refuse every proof).
- **Checked before release.** A slot counts only if its payload hash is the slot digest computed
  here, its key hashes to the `signer_pubkey_hash` the deployment registers for that provider,
  and its signature verifies; a daemon down, slow, refusing or failing a check is left out and
  logged (`signal_provider_failed`, by provider id).
- **Fewer than M** is `503 PROVIDER_UNAVAILABLE` with `Retry-After: 30`; the nonce stays spent.
  At least M answers `200` with every slot that signed (`providerCount` is N, the providers
  asked).
- **Test signals.** One provider score of 10 at full weight per slot: no screening is behind them,
  as no KYC is behind the test credential.
- `/healthz` adds `signalProviders` (`ok`, `unavailable` or `unreachable` by provider id, each
  daemon given 2 s, read concurrently with the rest), apart from `checks`: a provider down lowers how many sign and does not stop 0x04 issuing. `/metrics`
  counts `xochi_issuer_signal_requests_total{outcome="signed"|"provider_unavailable"}`.

## World ID

A World ID instance is this service with every `ISSUER_WORLD_ID_*` variable set (some but not all
stops startup). It runs beside the test issuer, with its own provider (4), origin
(`issuer-world-stg.xochi.fi`, `issuer-world-sepolia-stg.xochi.fi`), daemon and state directory,
and serves the World ID path only: `ISSUER_SIGNAL_DAEMONS` must be unset. The wire format for its
two endpoints is the widget's `packages/widget/src/credential/request.ts` ("World ID"), which
`src/world-id/request.ts` re-exports.
World ID 4.0 with IDKit 4.x (docs.world.org): the widget runs `IDKit.request({ app_id, action,
rp_context, allow_legacy_proofs: true, environment }).preset(orbLegacy({ signal: holder }))`.

- **RP context.** `POST /world-id/rp-context` with `{ "action" }` answers `{ app_id, action,
environment, rp_context }`, the `rp_context` signed here with the portal's `signing_key`
  (`ISSUER_WORLD_ID_SIGNING_KEY_FILE`; never in the browser, never logged), exactly as IDKit's
  `signRequest` signs (`src/world-id/rp.ts`, held to `@worldcoin/idkit-core` by
  `test/world-id.test.ts`). Only the configured action; each answer spends the client's per-IP
  budget (IPv6 keyed by /64) and its network prefix's (IPv6 /48, IPv4 /24,
  `ISSUER_RATE_LIMIT_RP_CONTEXTS_PER_PREFIX`); a refusal spends its reject budget. There is no
  global limit on contexts, which one client could spend for everyone: signing one is a local
  ECDSA signature and stores nothing, while what a context leads to (World calls, publications)
  stays under the per-client, per-holder and global credential budgets. Nothing is stored per context:
  the nonce is `0x00 || created_at || random || HMAC(process key)[0..16]` (`RpNonceBook`), so it
  is checked without state and expires 300 s after `created_at`; only nonces a credential request
  has spent are kept, for the nonce's whole lifetime by a monotonic clock (`performance.now`), so
  a wall clock stepped back cannot prune and reopen a spent nonce, and one stepped forward locks
  nothing once it is back (only the contexts issued while it was ahead, which then read as dated
  in the future). The key is per process: after a restart the holder fetches a new context.
- **Credential request.** `POST /world-id/credentials` is the wallet-signed credential request
  plus `idkitResult`, the IDKit result. The holder's message starts `Xochi World ID
credential request` (so it never passes as a 0x04 or 0x09 request) and names the result's
  action and RP nonce. Checked in order: body; origin, deployment and freshness; the holder's
  signature; the result's `environment` and `action` against ours; its `signal_hash` against
  `hashSignal(holder)` (the wallet's 20 bytes; a proof made for another wallet stops here,
  before World is asked); then capacity: while the tree is full a new holder's request is checked
  cheaply first (wallet nonce unused, RP nonce valid, neither spent), may trigger a reclaim pass
  (at most one a minute), and is `503 ISSUER_FULL`, charged to the reject budget; then, in one
  synchronous step, the request nonce (spent durably), the RP
  nonce (this issuer signed it, unspent, unexpired; `WORLD_ID_EXPIRED` otherwise) and the budgets
  (as for 0x04); then World's verify API, `POST {ISSUER_WORLD_ID_VERIFY_URL}/api/v4/verify/{rp_id}`,
  outside the issuing queue and holding no queue slot (a slow World never holds up plain
  renewals; the slot is taken after World answers). The body is rebuilt from
  the checked fields only (`protocol_version`, `nonce`, `action`, `environment` and the one
  response's `identifier`, `signal_hash`, `proof`, `merkle_root`, `nullifier`), never the
  holder's raw JSON. The answer is read as World's OpenAPI documents it (docs.world.org,
  api-reference/developer-portal/verify, `VerifyV4SuccessResponse`: `success` and `results`
  required, `nullifier` an optional plain string, each `VerifyV4Result` `{ identifier, success,
  nullifier? }`): a successful `orb` entry is required, and every nullifier it gives (top level
  or in that entry, hex or decimal; at least one) must equal the one sent. Any other `4xx` is
  `WORLD_ID_INVALID`; World's per-result codes (`results[].code`, where its `400
  all_verifications_failed` names the reason) are logged with its top-level code. World's v4 API
  answers a repeat nullifier with success, so one human, one wallet is this instance's own check
  below. World calls are bounded: at most 8 in flight (`503 ISSUER_BUSY` past that),
  and after 5 outages in a row a breaker answers `WORLD_ID_UNAVAILABLE` for 30 s without calling
  World. An outage (`5xx`, `429`, 10 s timeout, open breaker) is `503 WORLD_ID_UNAVAILABLE` with
  `Retry-After: 30` and spends the client's reject budget, except an open breaker's (it says
  nothing about the client). On an outage, a full call cap, a full queue after World answered
  (`503 ISSUER_BUSY`), or a capacity or availability refusal after World verified, the RP nonce
  and the budgets are refunded once per RP nonce; a second time they stay spent, so a failing
  World is never called for free. Then, in a queue slot, the nullifier and the issuing below.
- **One human, one wallet per action.** A wallet this instance already verified is re-issued
  (a renewal; its nullifier is not looked at). Otherwise a nullifier seen before is `409
WORLD_ID_ALREADY_USED`; a new one is reserved durably, the credential issued and published,
  the wallet recorded as a World ID holder, and only then the nullifier kept. A failure settles
  the reservation by `holders.json`: kept if the wallet was already recorded (a failure after the
  commit; `holders.json` is written before memory changes); held, with the root and its
  `notAfter`, if a publish was attempted and may still land (a receipt timeout: the send can be
  mined up to `notAfter`); freed otherwise. Held reservations are settled at startup and by the
  recovery timer (`ISSUER_WORLD_ID_RECOVERY_INTERVAL_SECONDS`, 60 s), queued: the Oracle's
  `getCredentialRoot` and the block timestamp are read at one block; on chain, the nullifier is
  kept and the wallet recorded; absent at a block past `notAfter` (the send can no longer
  land), freed; absent earlier (also what a lagging node shows) or no answer, still held. The
  human gets `409 WORLD_ID_ALREADY_USED` while it is held.
- **Least linking.** `nullifiers.json` holds only `HMAC-SHA256(nullifier-key, nullifier)`, with
  no wallet and no time; wallets are only in `holders.json`. A reservation in flight is `pending
{ hmac, holder }`; at startup one whose holder is a World ID holder (its publication committed)
  is kept, any other freed (`world_id_reservations_recovered` in the log). Logs, refusals and
  receipts never carry a nullifier. `used` is written sorted, so its order does not line up with
  the World ID holders' order. The key lives with the state directory and cannot be rotated by
  design (a new key would orphan every stored HMAC); this protects against a leaked state
  directory or backup, not against World, whose verify API sees each nullifier beside its
  `signal_hash` (the hash of the wallet).
- **Renewals.** `POST /credentials` on this instance re-issues only its World ID holders (`403
WORLD_ID_REQUIRED` for any other wallet): the plain wallet-signed path, no World round trip.
  World ID holders are kept after their credentials expire, so a holder can always renew, on
  either path.
- **Credential.** `credentialType` 1 (the circuit takes 1 to 4; ERC-8262 has no personhood type,
  and adding one is a circuit change) with the private attribute `XOCHI_WORLD_ORB`
  (`WORLD_ORB_CREDENTIAL_ATTRIBUTE`). On chain it reads like any type-1 credential; the widget
  words it "Human verified by World ID; credential signed by Xochi's issuer".
- **Orb only, one protocol.** Only World ID 3.0 Orb results (`identifier: "orb"`, the
  `orbLegacy` preset) are taken. World ID 4.0's `proofOfHuman` returns RP-scoped nullifiers, a
  different space from legacy ones: taking both would give one human two nullifiers per action.
  Moving to `proofOfHuman` means a new action (and a new state directory).
- **Staging values.** The staging World app (public values; the role passes them, the source
  names none):

  ```bash
  ISSUER_WORLD_ID_APP_ID=app_3125140908951847c7425cb7635f092e
  ISSUER_WORLD_ID_RP_ID=rp_a561e2d5635bc8a5
  ISSUER_WORLD_ID_SIGNER_ADDRESS=0x7F6Fe8C15c0545a9bc750A5e96d63A8d828443d9
  ISSUER_WORLD_ID_ACTION=xochi-personhood-84532   # -11155111 on Ethereum Sepolia
  ISSUER_WORLD_ID_ENVIRONMENT=staging
  ISSUER_WORLD_ID_SIGNING_KEY_FILE=/run/secrets/erc8262/world-id-signing-key   # ansible-vault
  ```

- **State.** A state directory belongs to one kind of instance and one action: startup refuses a
  test issuer's state, or another action's (bump the action's suffix to reset, with a fresh
  state directory). It also fails closed on lost or partly restored nullifier state, which would
  let every verified human bind a second wallet: `nullifiers.json` without `nullifier-key`; no
  `nullifiers.json` while `holders.json` has World ID holders or any publication; a key whose
  check value (`HMAC(key, "xochi-nullifier-key-check")`, stored in the file) differs; fewer
  nullifiers (used plus pending) than World ID holders. Each stops startup (restore both files
  from the same backup). The key is created only together with a new `nullifiers.json`.
- **Environments.** `staging` (World's simulator) is refused on any chain but the testnets and a
  local chain; `production` requires `ISSUER_WORLD_ID_SIGNER_ADDRESS`. The verify URL is
  exactly `https://developer.world.org`; another (loopback http) only on a local chain
  (`ISSUER_ALLOW_UNPUBLISHED_DEPLOYMENT=1` with a loopback RPC), for the tests' fake World.
- `/healthz` adds `worldId` (`ok`, `unavailable`, `unreachable`: a GET on the verify URL within 2
  s, cached 10 s) apart from `checks`, as renewals do not need World. `/metrics` counts
  `xochi_issuer_world_id_total{outcome="issued"|"renewed"|"already_used"|"invalid"|"unavailable"|"breaker_open"}`.

On chain a provider-4 attestation says publicly that the wallet's holder is an Orb-verified human;
the widget says so before the holder proceeds.

## Remaining risk

The issuer is open to anyone with a wallet; that is the point of a test provider. What is left:

- **Sybil holders.** An attacker with many addresses (many /64s or IPv4s) and fresh wallets can
  still add `ISSUER_NEW_HOLDERS_PER_IP_PER_DAY` holders per address per day, up to the global
  budget (`ISSUER_RATE_LIMIT_GLOBAL` publishes per window, each costing the publisher gas). Such
  holders never prove, so their slots return after `ISSUER_PROOF_GRACE_SECONDS`; filling the
  tree needs `ISSUER_MAX_HOLDERS` new holders inside one grace period, which the global budget
  makes slow (4096 at 120/h is about 34 h against a 2 h grace). Alert on `/healthz` (capacity)
  and `xochi_issuer_capacity_refusals_total`; the remedy is a higher `ISSUER_MAX_HOLDERS` or a
  lower global budget.
- **Gas.** The global budget bounds publishes, not their price: keep the publisher funded only
  as the runbook says (the check timer alerts on its balance).
- **Budgets reset on restart.** Rate-limit windows live in memory; nonces and holders do not.

## Endpoints

| Method  | Path                    | Answer                                                                                                                                                                                                                                                                                                                                                           |
| ------- | ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET     | `/healthz`              | `200` when it can issue, else `503`; `{ status, checks, chainId, providerId, publisher, credentialSigner, holders, maxHolders }`. Checks: RPC chain, daemon health, daemon key = Oracle signer, publisher = Oracle publisher with balance, capacity (`full` while new holders are refused), and `oracleProvider` for a provider outside the config. Cached 10 s. |
| GET     | `/metrics`              | Prometheus text: requests by status, 429s by budget, `xochi_issuer_holders` / `_max_holders` / `_capacity_full`, capacity refusals, reclaimed holders, publications. No addresses.                                                                                                                                                                               |
| POST    | `/credentials`          | `200` the `IssuedCredentialResponse`; refusals are the version-1 refusal body (below)                                                                                                                                                                                                                                                                            |
| POST    | `/compliance-signals`   | `200` the `ComplianceSignalsResponse` (0x09); same refusals, plus `PROVIDER_UNAVAILABLE`; `404` while no signal provider is configured                                                                                                                                                                                                                           |
| POST    | `/world-id/rp-context`  | World ID instance only (else `404`): `200` `{ app_id, action, environment, rp_context }`; "World ID"                                                                                                                                                                                                                                                             |
| POST    | `/world-id/credentials` | World ID instance only (else `404`): `200` the `IssuedCredentialResponse`; the refusals below plus the `WORLD_ID_*` codes                                                                                                                                                                                                                                        |
| OPTIONS | every POST path         | CORS preflight, `204`, for `ISSUER_CORS_ORIGINS` only                                                                                                                                                                                                                                                                                                            |

Every refusal (any path) is `{ "version": 1, "code", "message", "retryAfterSeconds"?, "error" }`,
the contract in the widget's `src/credential/request.ts` (`credentialRefusalBody`). `code` is
stable; `message` is the reason below, repeated as `error` for widgets older than version 1.
`retryAfterSeconds` and the `Retry-After` header (exposed to CORS) come together, on every 429,
on `ISSUER_BUSY` and on `PROVIDER_UNAVAILABLE`. No refusal names a client address, holder, nonce or limit value. Refusals on any path, the 404 and an unexpected 500 included, carry CORS for the configured origins.

| Status | `code`                             | `message`                                                                     |
| ------ | ---------------------------------- | ----------------------------------------------------------------------------- |
| 400    | `MALFORMED`                        | `malformed credential request`, `body is not JSON`                            |
| 400    | `CLIENT_ADDRESS_MISSING`           | `missing client address` (proxy header absent or not an IP)                   |
| 403    | `ORIGIN_NOT_ALLOWED`               | `origin not allowed`                                                          |
| 403    | `WRONG_ISSUER`                     | `request is for another issuer`                                               |
| 403    | `WRONG_DEPLOYMENT`                 | `request is for another deployment`                                           |
| 403    | `REQUEST_EXPIRED`                  | `request is stale or from the future`                                         |
| 403    | `BAD_SIGNATURE`                    | `signature does not match the holder`                                         |
| 404    | `NOT_FOUND`                        | `not found`                                                                   |
| 409    | `NONCE_REPLAYED`                   | `nonce already used`                                                          |
| 413    | `MALFORMED`                        | `request too large` (16 KB)                                                   |
| 429    | `RATE_LIMITED_REJECTS`             | `rate limited`: the client's refused-request budget (before the body is read) |
| 429    | `RATE_LIMITED_IP`                  | `rate limited`: the client's signed-request budget                            |
| 429    | `RATE_LIMITED_IP_DAILY_NEW_HOLDER` | `rate limited`: the client's new holders per 24 h                             |
| 429    | `RATE_LIMITED_HOLDER`              | `rate limited`: the holder's budget                                           |
| 429    | `RATE_LIMITED_GLOBAL`              | `rate limited`: the global publication budget                                 |
| 500    | `INTERNAL`                         | `issuing failed` (cause in the log, `issue_failed`), `internal error`         |
| 503    | `ISSUER_BUSY`                      | `issuer is busy` (queue full, `Retry-After: 5`)                               |
| 503    | `ISSUER_FULL`                      | `issuer is full` (`ISSUER_MAX_HOLDERS`)                                       |
| 503    | `UNAVAILABLE`                      | `issuer unavailable` (daemon key is not the Oracle's signer)                  |
| 503    | `PROVIDER_UNAVAILABLE`             | `too few providers signed` (0x09: fewer than M; `Retry-After: 30`)            |

A World ID instance adds these codes (`WORLD_ID_REFUSAL_CODES`); a widget that does not know one
reads it by status and keeps it as `rawCode`:

| Status | `code`                  | `message`                                                                                                                      |
| ------ | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| 403    | `WORLD_ID_INVALID`      | `World ID proof is for another wallet` / `environment` / `action`, `World ID proof was refused`, `action is not this issuer's` |
| 403    | `WORLD_ID_EXPIRED`      | `World ID request expired` (RP nonce unknown, used or expired: fetch a new RP context)                                         |
| 403    | `WORLD_ID_REQUIRED`     | `verify with World ID first` (`POST /credentials` for a wallet that is not a World ID holder)                                  |
| 409    | `WORLD_ID_ALREADY_USED` | `World ID already used for another wallet` (this instance's nullifier check)                                                   |
| 503    | `WORLD_ID_UNAVAILABLE`  | `World ID is unavailable` (World's verify API did not answer; `Retry-After: 30`)                                               |

## Configuration

Validated with zod at startup. The deployment always comes from `@xochi/sdk`'s vendored
`PUBLISHED_DEPLOYMENTS` (`getDeployment(chainId)`); `ISSUER_DEPLOYMENT_FILE`, when set, must equal
it value for value.

| Env                                         | Default                       | Meaning                                                                                                                                                      |
| ------------------------------------------- | ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `ISSUER_PUBLIC_ORIGIN`                      | required                      | The only `issuer` accepted, e.g. `https://issuer-stg.xochi.fi`; https, or http on loopback                                                                   |
| `ISSUER_CORS_ORIGINS`                       | none                          | Comma-separated browser origins, e.g. `https://widget-stg.xochi.fi`; others get `403`                                                                        |
| `ISSUER_HTTP_HOST` / `ISSUER_HTTP_PORT`     | `127.0.0.1` / `8080`          | Listen address                                                                                                                                               |
| `ISSUER_CHAIN_ID`                           | required                      | A chain `@xochi/sdk` publishes (84532, 11155111)                                                                                                             |
| `ISSUER_RPC_URL`                            | required                      | JSON-RPC for that chain                                                                                                                                      |
| `ISSUER_DEPLOYMENT_FILE`                    | the published one             | ERC-8262 `deployments/<chainId>.json`; must equal the published copy                                                                                         |
| `ISSUER_ALLOW_UNPUBLISHED_DEPLOYMENT`       | `0`                           | `1` accepts a differing file, only with a loopback RPC (local anvil)                                                                                         |
| `ISSUER_PROVIDER_ID`                        | required                      | Provider whose roots it publishes; a config provider must be in the deployment, any other is pinned from the Oracle ("Providers outside the config")         |
| `ISSUER_PROVIDER_CHECK_INTERVAL_SECONDS`    | `60`                          | Provider outside the config: how often its Oracle publisher and signer are read again                                                                        |
| `ISSUER_SIGNER_DAEMON_URL`                  | required                      | The chain's daemon; loopback http only                                                                                                                       |
| `ISSUER_SIGNER_ROOT_API_KEY_FILE`           | required                      | File with the daemon's `SIGNER_CREDENTIAL_ROOT_API_KEY`                                                                                                      |
| `ISSUER_PUBLISHER_KEYSTORE`                 | required                      | Foundry keystore of the provider's publisher                                                                                                                 |
| `ISSUER_PUBLISHER_PASSWORD_FILE`            | required                      | Its password file                                                                                                                                            |
| `ISSUER_STATE_DIR`                          | required                      | Durable state (below); the role mounts host `state/`                                                                                                         |
| `ISSUER_BASE_ISSUANCE_FILE`                 | `<state>/issuance.json`       | Operator holders (ERC-8262 issuance format); the default path missing means none, a named file missing stops startup                                         |
| `ISSUER_CLIENT_IP_HEADER`                   | socket peer                   | Header the proxy sets, e.g. `cf-connecting-ip`; required off loopback or with `ISSUER_TRUST_PROXY=1`                                                         |
| `ISSUER_TRUST_PROXY`                        | `0`                           | `1`: behind a proxy even on a loopback bind (requires the header)                                                                                            |
| `ISSUER_CREDENTIAL_LIFETIME_SECONDS`        | `259200` (72 h)               | Credential expiry from issuance (chain time); 1 h to 7 d                                                                                                     |
| `ISSUER_PROOF_GRACE_SECONDS`                | `7200`                        | Time an issued credential may stay unproven before its slot can be reclaimed                                                                                 |
| `ISSUER_JURISDICTION_IDS`                   | `0,1,2,3,4`                   | Jurisdictions searched for the holder's 0x04 attestation when reclaiming                                                                                     |
| `ISSUER_SIGNING_WINDOW_SECONDS`             | `1800`                        | `notAfter - now` of each publication; at most the daemon's `SIGNER_CREDENTIAL_ROOT_MAX_VALIDITY_SECONDS`                                                     |
| `ISSUER_RATE_WINDOW_SECONDS`                | `3600`                        | Window of every rate limit                                                                                                                                   |
| `ISSUER_RATE_LIMIT_PER_IP`                  | `20`                          | Verified requests per client address per window                                                                                                              |
| `ISSUER_RATE_LIMIT_REJECTS_PER_IP`          | `10`                          | Refused or replayed requests per client address per window; then `429` before the body is read                                                               |
| `ISSUER_NEW_HOLDERS_PER_IP_PER_DAY`         | `3`                           | New holders per client address per 24 h                                                                                                                      |
| `ISSUER_RATE_LIMIT_PER_HOLDER`              | `6`                           | Signed requests per holder per window                                                                                                                        |
| `ISSUER_RATE_LIMIT_GLOBAL`                  | `120`                         | Signed requests (publishes) per window                                                                                                                       |
| `ISSUER_RATE_LIMIT_RP_CONTEXTS_PER_PREFIX`  | `120`                         | World ID instance: RP contexts signed per window per network prefix (IPv6 /48, IPv4 /24)                                                                     |
| `ISSUER_WORLD_ID_RECOVERY_INTERVAL_SECONDS` | `60`                          | World ID instance: how often held reservations are settled from the chain                                                                                    |
| `ISSUER_MAX_HOLDERS`                        | `4096`                        | Credentials in one tree (operator plus issued); full is reported on `/healthz` and `/metrics`                                                                |
| `ISSUER_MAX_PENDING`                        | `16`                          | Queued requests before `503`                                                                                                                                 |
| `ISSUER_SIGNAL_DAEMONS`                     | none                          | 0x09 signers, `<providerId>=<url>` comma-separated, e.g. `1=http://127.0.0.1:8548,2=http://127.0.0.1:8549`; each in the deployment, loopback http, at most 5 |
| `ISSUER_SIGNAL_API_KEY_FILES`               | none                          | Each daemon's signals bearer key file (`SIGNER_API_KEY`), `<providerId>=<path>`; the same providers                                                          |
| `ISSUER_SIGNAL_CONFIG_WEIGHTS`              | `100,0,0,0,0,0,0,0`           | The deployment config's 8 weights (their Pedersen hash is its `configHash`), for the 0x09 provider set                                                       |
| `ISSUER_WORLD_ID_APP_ID`                    | none                          | World ID instance: the portal `app_id` (public, `app_...`), answered with each RP context                                                                    |
| `ISSUER_WORLD_ID_RP_ID`                     | none                          | The portal `rp_id` (public, `rp_...`): the verify path and each context's `rp_id`                                                                            |
| `ISSUER_WORLD_ID_ACTION`                    | none                          | The one action signed and accepted, e.g. `xochi-personhood-84532` (a new suffix resets uniqueness, with a new state directory)                               |
| `ISSUER_WORLD_ID_ENVIRONMENT`               | none                          | `staging` (World simulator; testnets and local only) or `production`; a result for the other is refused                                                      |
| `ISSUER_WORLD_ID_SIGNING_KEY_FILE`          | none                          | File with the portal `signing_key` (32 bytes hex; ansible-vault on the host)                                                                                 |
| `ISSUER_WORLD_ID_SIGNER_ADDRESS`            | none                          | The portal's RP signer address (public; required with `production`); startup refuses a signing key that signs as another address                             |
| `ISSUER_WORLD_ID_VERIFY_URL`                | `https://developer.world.org` | World's verify API; any other value only loopback http on a local chain (tests)                                                                              |

## State and the refresh timer

Under `<ISSUER_STATE_DIR>/issuer/` (0700; files 0600, written atomically: temp file, fsync,
rename, directory fsync):

| File            | Contents                                                                                                                 |
| --------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `holders.json`  | Issued credentials (holder, type, attribute, expiry, when first proved), last epoch and last publication (root, cid, tx) |
| `nonces.json`   | Spent nonces until stale, and the highest chain time seen                                                                |
| `issuance.json` | Merged issuance in ERC-8262 `credential-tree.ts` format: operator holders, then issued, unexpired holders                |
| `log-salt`      | HMAC key for log references                                                                                              |

A World ID instance also keeps its action and World ID holders in `holders.json` (`worldId`),
`nullifiers.json` (nullifier HMACs and in-flight reservations; "World ID") and `nullifier-key`
(their HMAC key).

The refresh timer keeps every holder's credential provable between requests: it runs ERC-8262
`credential-tree.ts` on `issuer/issuance.json` (not the operator file, which the role rewrites on
each run) for a new epoch, has the daemon sign and publishes it with `publish-credential-root.sh`.
The issuer rewrites the file at startup and after each publication. A holder's newest witness is
in the timer's `trees/tree-<epoch>.json` or from a new `POST /credentials`.

## Deploy

The role starts it in the network namespace of the chain's daemon (`network_mode:
container:erc8262-signer-84532`), so the daemon stays bound to `127.0.0.1:8548`, with cwd the
xochi-sdk checkout. It listens on `0.0.0.0` for cloudflared, so it must pass
`ISSUER_CLIENT_IP_HEADER=cf-connecting-ip` (the issuer refuses to start otherwise):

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

### Both testnets

One issuer serves one chain (its daemon pins one chain and Oracle, and its state belongs to one
deployment), so Ethereum Sepolia runs a second instance beside Base Sepolia's, with the same
image, keystore and daemon key:

| Per chain                                             | Base Sepolia                       | Ethereum Sepolia                           |
| ----------------------------------------------------- | ---------------------------------- | ------------------------------------------ |
| Network namespace (daemon on `127.0.0.1:8548`)        | `container:erc8262-signer-84532`   | `container:erc8262-signer-11155111`        |
| `ISSUER_CHAIN_ID`, `ISSUER_RPC_URL`                   | `84532`, its RPC                   | `11155111`, its RPC                        |
| `ISSUER_DEPLOYMENT_FILE`                              | `deployments/84532.json`           | `deployments/11155111.json`                |
| `ISSUER_PUBLIC_ORIGIN` (its own hostname)             | e.g. `https://issuer-stg.xochi.fi` | e.g. `https://issuer-sepolia-stg.xochi.fi` |
| `ISSUER_STATE_DIR` (never shared: startup refuses it) | its own                            | its own                                    |

The refresh timer then builds each chain's tree from that chain's issuer's
`issuer/issuance.json` and publishes it on that chain only. The widget lists both under
`credentialProof.chains`, each with its own `issuerUrl`.
`test/chains.anvil.test.ts` runs this layout end to end.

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

`test/chains.anvil.test.ts` runs both testnets as staging does: anvils as 84532 and 11155111,
one SoftHSM key behind a daemon per chain, an issuer per chain; the widget's `chains` settings
prove on Sepolia only, the receipt names the provider from `providerNames`, a renewal while
valid lands, and each issuer refuses the other chain (`WRONG_DEPLOYMENT`).

`test/multi.anvil.test.ts` runs 0x09 the same way with three SoftHSM tokens and three daemons
(providers 1, 2, 3): the widget's `requestComplianceSignals` / `proveComplianceSignals` /
`submitCredential` land 3 of 3 and, with provider 3 down, 2 of 3 for US, the receipt read back
from the transaction names the signers ("Providers 1, 2 (2 of 3)"), a daemon answering with
another provider's key is left out, and with 2 and 3 down US is `PROVIDER_UNAVAILABLE` while EU
(floor 1) still signs.

`test/world.anvil.test.ts` runs a World ID instance against a local fake World (a real HTTP
server whose RP-signature check and signal hash are World's own `@worldcoin/idkit-core` code,
`test/world-fake.ts`): an Orb-verified wallet gets a `XOCHI_WORLD_ORB` credential and proves 0x04
on chain; a proof for another wallet or environment is refused before World is asked; a second
wallet for the same human is `WORLD_ID_ALREADY_USED`; a World ID holder renews on both paths
while other wallets get `WORLD_ID_REQUIRED`; a World outage is `WORLD_ID_UNAVAILABLE` and the
same proof then issues; a context the issuer never signed, and a result World refuses for a bad
RP signature, are refused; a crash's reservations are resolved at restart; and no log or state
file carries a nullifier. Provider 1 plays provider 4 there (the local ERC-8262 config has
providers 1 to 3). `test/world-id.test.ts` covers the parts without a chain.

`test:anvil` runs everything for real: ERC-8262 deployed by its own scripts on anvil (84532), a
SoftHSM token provisioned with `softhsm2-util` and `pkcs11-tool`, the reference daemon and this
service as separate processes, and the widget's `requestCredential` / `proveCredential` (bb.js) /
`submitCredential`. It covers origin binding, replay across a restart, rate limits, CORS, the
log redaction, and the timer's path (ERC-8262 `credential-tree.ts` on the exported issuance,
signed by the daemon, published by `PublishCredentialRoot.s.sol`, proved by the holder), the
proxy header and reject budget, /64 keys, the new-holder cap, capacity on `/healthz` and
`/metrics` with reclaiming, and publishes confirmed on chain through a faulty RPC proxy. It
needs anvil, forge, cast, SoftHSM, OpenSC and an ERC-8262 checkout with `credential-tree.ts`
(beside the repo or `ERC_8262_PATH`); it skips locally without them and fails in CI (job
`issuer`). `npm run generate:tree-vector` rewrites the shared vector from ERC-8262's script.
