# xochi-stealth-claim

Claim a Xochi stealth payment with no Xochi or Riddler service. Private, not on npm. The
walkthrough is [docs/guides/claim-without-xochi.md](../../docs/guides/claim-without-xochi.md);
this README holds the rules and the test setup.

## Rules

- It prints transactions. It sends only with `--broadcast`.
- Keys come from an env var or a file, never from argv. No private key or signature is ever
  printed, written or sent. Signed transactions and signed UserOps are printed; they can only
  pay the destination you chose.
- It contacts only the endpoints you pass: `--rpc`, `--bundler`, `--paymaster`, `--l1-rpc`.
- Pins come from published packages, never from a server: the EntryPoint v0.8 and announcer
  from `@xochi/signer`; the Simple7702 delegates (`TRUSTED_7702_DELEGATES`) and SimpleAccount
  factories (`TRUSTED_STEALTH_FACTORIES`) from `@xochi/client`. A chain without a pinned
  delegate refuses `claim userop`. `claim eoa` works on every chain.
- `claim userop` runs the op through `@xochi/signer` `verifyEip7702ClaimUserOp` before
  signing, the same check the Xochi client runs on a server-built op.
- The scan keeps both matchers: `address(P') == announced` (`eip7702`) and
  `counterfactual(owner) == announced` under a pinned factory (`simple_account`).

## Commands

```bash
npm ci && npm run build
node dist/cli.js --help
```

| Command         | What it builds                                                                    |
| --------------- | --------------------------------------------------------------------------------- |
| `keys`          | the message to sign; with a key source, the public keys and meta-address          |
| `scan`          | every scheme-1 announcement in a block range, view-tag filtered, matched to keys  |
| `claim eoa`     | path (a): a signed `transfer()` from `P'`, and how much ETH `P'` needs first      |
| `claim userop`  | path (b): a signed 7702 UserOp (tuple on the first op), ERC-7677 paymaster        |
| `claim legacy`  | `EntryPoint.depositTo(account)` + `handleOps([op], funder)` from your funder EOA  |
| `force-include` | the L1 transaction from `P'`: Base `depositTransaction`, Arbitrum `sendL2Message` |

## Pending replacements (item 416)

Code marked `REPLACE-WITH-SIGNER` / `REPLACE-WITH-CLIENT` is local until the item 416 signer
helpers, spec vectors and `TRUSTED_SIMPLE7702_DELEGATES` are released:

- `src/scan.ts` `matchAnnouncement`: the `P'` matching helper;
- `src/common.ts` `encodeExecuteTransfer`, `src/userop.ts` (tuple and op assembly) and
  `src/legacy.ts` (op packing): the 7702 tuple and userOpHash helpers;
- `src/constants.ts` `trustedDelegates`: `TRUSTED_SIMPLE7702_DELEGATES`.

Hashing and signing already come from `@xochi/signer` 0.12.0 (`computeUserOpHash`,
`signEip7702Authorization`, `signUserOpHash`).

## Tests

`npm test` runs the network-free suite. The fork test reuses Riddler's item 416 fork fixture
(`test/fork/xochi/fixtures/` in axol-io/Riddler PR #1603: the `sig-a` stealth vector and the
test VerifyingPaymaster v0.8) on a Base fork with a local Alto bundler. It pays the vector's
meta-address Riddler-style (transfer, then announce), scans, and claims by path (a), path (b)
(first op with tuple, later op without, and a front-run tuple), and the legacy path. With an
Ethereum fork it also sends both forced-inclusion transactions.

```bash
anvil --port 18559 --fork-url "$BASE_RPC" --chain-id 8453 --hardfork prague --auto-impersonate
anvil --port 18560 --fork-url "$ETH_RPC" --chain-id 1          # optional, forced inclusion
podman run --rm --network host --entrypoint node ghcr.io/pimlicolabs/alto \
  src/lib/cli/alto.js run --entrypoints 0x4337084D9E255Ff0702461CF8895CE9E3b5Ff108 \
  --executor-private-keys 0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d \
  --utility-private-key 0x47e179ec197488593b187f80a00eb0da91f1b9d0b13f8733639f19c30a34926a \
  --safe-mode false --port 14338 --rpc-url http://127.0.0.1:18559
RIDDLER_FORK_FIXTURES=../Riddler/test/fork/xochi/fixtures L1_ANVIL_URL=http://127.0.0.1:18560 \
  npm run test:fork
```

The keys above are anvil's public test keys. `https://mainnet.base.org` rate-limits a fork;
use any other Base RPC.
