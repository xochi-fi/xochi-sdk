# xochi-stealth-claim

Claim a Xochi stealth payment with no Xochi or Riddler service. Private, not on npm. The
walkthrough is [docs/guides/claim-without-xochi.md](../../docs/guides/claim-without-xochi.md);
this README holds the rules and the test setup.

## Rules

- It prints transactions. It sends only with `--broadcast`.
- There is no default key source. A secret is read only from the source a flag names
  (`--backup-file` with its recovery code, `--signature-file`, `--signature-env`,
  `--signature-stdin`, `--wallet-key-env`) or typed at a hidden prompt in a terminal; never
  from argv. No private key, signature or recovery code is ever printed, written or sent.
- A v2 identity (seed backup plus recovery code) and a legacy v1 identity (wallet signature)
  both give scheme 1 keys; every command takes either. Signed transactions and signed UserOps are printed; they can only
  pay the destination you chose.
- It contacts only the endpoints you pass: `--rpc`, `--bundler`, `--paymaster`, `--l1-rpc`.
- Pins come from `@xochi/*` packages, never from a server: the EntryPoint v0.8 and announcer
  from `@xochi/signer`; the Simple7702 delegates (`TRUSTED_7702_DELEGATES`) and SimpleAccount
  factories (`TRUSTED_STEALTH_FACTORIES`) from `@xochi/client`. A chain without a pinned
  delegate refuses `claim userop`. `claim eoa` works on every chain.
- `claim userop` runs the op through `@xochi/signer` `verifyEip7702ClaimUserOp` before
  signing, the same check the Xochi client runs on a server-built op.
- The scan keeps both matchers: `address(P') == announced` (`eip7702`) and
  `counterfactual(owner) == announced` under a pinned factory (`simple_account`).

## Commands

`@xochi/signer` and `@xochi/client` are the in-repo packages (`file:` links), so they are
built first, from the repo root:

```bash
npm ci && npm run build -w @xochi/signer && npm run build -w @xochi/client   # repo root
cd tools/stealth-claim && npm ci && npm run build
node dist/cli.js --help
```

| Command         | What it builds                                                                    |
| --------------- | --------------------------------------------------------------------------------- |
| `keys`          | the message to sign; with a key source, the public keys and meta-address          |
| `scan`          | announced payments matched to your keys, then every restealth hop from them       |
| `claim eoa`     | path (a): a signed `transfer()` from `P'`, and how much ETH `P'` needs first      |
| `claim userop`  | path (b): a signed 7702 UserOp (tuple on the first op), ERC-7677 paymaster        |
| `claim legacy`  | `EntryPoint.depositTo(account)` + `handleOps([op], funder)` from your funder EOA  |
| `force-include` | the L1 transaction from `P'`: Base `depositTransaction`, Arbitrum `sendL2Message` |

`--to restealth` claims to the restealth destination `P''` of the payment's `address(P')`
(SPEC §2.4), the Xochi app's private default. `@xochi/signer` `restealthDestination` refuses
unless your keys recover `P''`, and `scan` finds it again with no announcement.

## Restealth scan

`scan` returns the closure SPEC §2.4 requires. It starts from each announced payment that
matched (`hop: 0`). For each one that was claimed onward, it adds the restealth destination
of its `address(P')` (`hop: 1`, `restealthOf`), and keeps going while each hop was claimed too.
An EOA counts as claimed once its nonce moved or it is 7702-delegated. A SimpleAccount counts
once it is deployed. Each hop prints `ephemeralPubKey` = `R''`, so the claim commands take it
like an announced payment. The walk stops after 64 hops.

## What comes from where

- `@xochi/signer`: key derivation, view tag, owner derivation, restealth, 57-byte metadata,
  the 7702 tuple digest and signature, the userOpHash and op signature, and
  `verifyEip7702ClaimUserOp`.
- `@xochi/client`: `TRUSTED_7702_DELEGATES` (1, 8453, 42161, 84532) and
  `TRUSTED_STEALTH_FACTORIES`.
- Local, pinned to `@xochi/spec` by `test/spec-vectors.test.ts`:
  - the matcher order (`stealth-7702.json` `match`);
  - the restealth hops a scan prints (`restealth`);
  - the first-op fields and `execute(transfer)` calldata (`userop-eip7702.json`).
- Local, run on chain by the fork test: the self-bundled `handleOps` packing. The signer has
  no helper for it, because the venue bundles.

## Tests

`npm test` runs the network-free suite, including the `@xochi/spec` vectors. The fork test
reuses Riddler's item 416 fork fixture (`test/fork/xochi/fixtures/` in axol-io/Riddler, merged
in #1603): the `sig-a` stealth vector and the test VerifyingPaymaster v0.8. It runs on a Base
fork, and on an Arbitrum One fork when `ARB_ANVIL_URL` and `ARB_ALTO_URL` are set, each with
a local Alto bundler. It pays the vector's meta-address Riddler-style (transfer, then
announce), then scans and claims by:

- path (a);
- path (b): a first op with a tuple, a later op without one, and a front-run tuple;
- the legacy path;
- `--to restealth` twice, `P'` to `P''` to `P'''`, then a scan that walks both hops.

With an Ethereum fork it also sends both forced-inclusion transactions.

```bash
anvil --port 18559 --fork-url "$BASE_RPC" --chain-id 8453 --hardfork prague --auto-impersonate
anvil --port 18561 --fork-url "$ARB_RPC" --chain-id 42161 --hardfork prague --auto-impersonate
anvil --port 18560 --fork-url "$ETH_RPC" --chain-id 1          # optional, forced inclusion
# one Alto per L2 fork: --port 14338 --rpc-url http://127.0.0.1:18559, --port 14339 … :18561
podman run --rm --network host --entrypoint node ghcr.io/pimlicolabs/alto \
  src/lib/cli/alto.js run --entrypoints 0x4337084D9E255Ff0702461CF8895CE9E3b5Ff108 \
  --executor-private-keys 0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d \
  --utility-private-key 0x47e179ec197488593b187f80a00eb0da91f1b9d0b13f8733639f19c30a34926a \
  --safe-mode false --port 14338 --rpc-url http://127.0.0.1:18559
RIDDLER_FORK_FIXTURES=../Riddler/test/fork/xochi/fixtures L1_ANVIL_URL=http://127.0.0.1:18560 \
  ARB_ANVIL_URL=http://127.0.0.1:18561 ARB_ALTO_URL=http://127.0.0.1:14339 npm run test:fork
```

The keys above are anvil's public test keys. Some of them are 7702-delegated to sweepers on
real chains; the test clears that forked code for its own roles. Public RPCs:

- `mainnet.base.org` rate-limits a fork;
- PublicNode's Arbitrum endpoint refuses state older than its head;
- `arb1.arbitrum.io` keeps about 8 minutes of state, so start that fork just before the run.
