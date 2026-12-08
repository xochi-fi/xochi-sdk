# Changelog

The issuer is private and never published; ansible-riddler pins it by commit.

## [Unreleased]

### Added

- World ID instance (provider 4, staging): with every `ISSUER_WORLD_ID_*` variable set the issuer serves `POST /world-id/rp-context` (an RP context signed as IDKit 4.x `signRequest` signs) and `POST /world-id/credentials` (a wallet-signed request plus an `orbLegacy` IDKit result, checked for environment, action and wallet signal, then verified by World's `POST /api/v4/verify/{rp_id}`), and issues `credentialType` 1 with the private attribute `XOCHI_WORLD_ORB`, one wallet per human per action. Nullifiers are stored least-linking (HMACs only; the crash window resolved at startup); `POST /credentials` renews World ID holders only; optional `ISSUER_WORLD_ID_SIGNER_ADDRESS` stops startup when the signing key signs as another address; the World verify body is rebuilt from checked fields and World's answer must name the same nullifier; RP nonces are stateless (time and MAC in the nonce, only spent ones kept); World is asked outside the issuing queue; startup fails closed on a missing nullifier key or file; staging is refused on mainnets and production requires the signer address; the verify URL is World's own except a loopback fake on a local chain; World calls are capped in flight and behind a breaker, World's 429 is an outage, and an outage or post-verify capacity refusal refunds the RP nonce and budgets once per RP nonce (and spends the reject budget); a queue slot and capacity are checked before World is asked; World's answer is read as its OpenAPI `VerifyV4SuccessResponse` documents it; RP nonces are judged by the clock's high-water mark and RP contexts have a global limit; startup also refuses a key check mismatch, fewer nullifiers than World ID holders, and a key alone after a publication; a reservation whose publish may have landed is held for startup recovery to settle from the Oracle; rate-limit refunds give back the exact event; `/healthz` reports `worldId` reachability; new refusal codes `WORLD_ID_INVALID`, `WORLD_ID_EXPIRED`, `WORLD_ID_ALREADY_USED`, `WORLD_ID_REQUIRED`, `WORLD_ID_UNAVAILABLE`. README "World ID".

### Fixed

- A landed root publish (receipt status 1) is read back at the receipt's block before the issuer answers, retried while a lagging RPC node answers stale; README "Rules", "Publishes confirmed on chain". Stale reads alone never fail the request.
