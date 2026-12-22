# Claim a stealth payment without Xochi

A Xochi stealth payment can always be claimed from your wallet's keys and a public RPC, with no
Xochi or Riddler service. This guide walks through it with `xochi-stealth-claim`
([`tools/stealth-claim`](../../tools/stealth-claim/README.md)). Each step also says what the tool
does, so you can do it with other tools.

The tool prints transactions and sends nothing unless you pass `--broadcast`. Keys are read from
an env var or a file, never from the command line, and no key or signature is ever printed or
sent.

```bash
npm ci && npm run build -w @xochi/signer && npm run build -w @xochi/client   # repo root
cd tools/stealth-claim && npm ci && npm run build
alias xsc="node $PWD/dist/cli.js"
```

## 1. Recover your stealth keys

Name one key source. The tool reads no secret by default, and never from the command line.

**A v2 identity** (set up with a passkey) restores from its seed backup and recovery code:

```bash
xsc keys --backup-file ./xochi-stealth-backup.json   # asks for the recovery code (hidden)
```

`--recovery-code-env NAME` reads the code from an env var instead. The backup is a
`xochi.stealth.seed-backup.v1` document; the keys are `@xochi/signer`
`deriveStealthIdentityV2(restoreStealthSeed(backup, code)).keys`.

**A legacy v1 identity** is a pure function of one signature: the wallet that received the
payment `personal_sign`s a fixed message.

```bash
xsc keys          # prints the exact message to sign
```

Sign that message with the receiving wallet (any wallet's "sign message"), then run the command
in a terminal and paste the signature at the hidden prompt:

```bash
xsc keys          # asks for the signature; prints your public keys and meta-address
```

`--signature-file PATH`, `--signature-stdin` and `--signature-env NAME` name the signature's
source instead. Check the meta-address matches the one Xochi shows. If you hold the wallet's
private key, use `--wallet-key-env NAME` (an env var holding the key) and the tool signs
locally instead. Treat the signature as a private key: anyone who has it holds your v1 stealth
keys.

The v1 derivation (`@xochi/signer` `deriveStealthKeys`): spending key =
`keccak256("stealth:spending:" + sigHex) mod n`, viewing key =
`keccak256("stealth:viewing:" + sigHex) mod n`, with `sigHex` the signature without `0x`. A
smart-wallet signature (Safe, ERC-1271, ERC-6492) is refused.

Every later command takes the same key source flags.

## 2. Find your payments

Every payment is announced by the ERC-5564 announcer `0x55649E01B5Df198D18D95b5cc5051630cfD45564`
(same address on every chain) as `Announcement(schemeId=1, stealthAddress, caller,
ephemeralPubKey, metadata)`.

```bash
xsc scan --rpc "$RPC" --chain-id 8453 --from-block 40000000
```

For each scheme-1 announcement the tool:

1. checks the view tag, the first metadata byte, against `keccak256(compress(viewingKey *
ephemeralPubKey))[0]`. A mismatch means it is not yours; this skips about 255 in 256
   announcements with one multiplication each;
2. derives the per-payment key `p' = spendingKey + keccak256(compress(viewingKey *
ephemeralPubKey)) mod n` and its address `P'`;
3. matches the announced address:
   - `P'` itself: scheme `eip7702`. The metadata is the 57-byte ERC-5564 layout
     `[viewTag][selector][token][amount]`;
   - `SimpleAccountFactory.getAddress(P', salt)` for a factory pinned in `@xochi/client`:
     scheme `simple_account` (older payouts). The metadata is the 109-byte Xochi layout
     `[viewTag][token][selector][amount][factory][salt]`.

Each match prints `scheme`, `account` (where the funds are), `stealthEOA` (`P'`),
`ephemeralPubKey`, `token`, the announced amount and the current `balance`. A zero balance means
already claimed. Public RPCs cap `eth_getLogs` ranges; `--chunk` sets the blocks per call.

**Restealth hops.** By default, the Xochi app claims a payment to a fresh stealth address of
your own, `P''`, and announces nothing (SPEC §2.4). `P''` is the ERC-5564 address for your own
meta-address from the ephemeral
`r = keccak256(viewingKey(32) || address(P')(20) || "xochi-restealth-v1") mod n`. Claiming
`P''` the same way pays `P'''`, and so on. So after the announced matches (`hop: 0`), `scan`
walks every hop. For each payment that was claimed (an EOA whose nonce moved or that is
7702-delegated, or a deployed SimpleAccount), it adds the restealth destination of its
`address(P')`. It keeps going while that hop was claimed too. Each hop prints `hop`,
`restealthOf` (the address whose claim paid it) and `ephemeralPubKey` (`R''`), and is claimed
like an `eip7702` payment.

## Held privately in the Xochi app

A claim in the Xochi app pays a fresh private address of your own keys by default: the
payment's restealth destination `P''`. The app lists those funds under **Held privately**.
Nothing announces a `P''`, and Xochi's sponsored claim pays out only the payments Xochi made.
**Move to my wallet** on a row sends `P''` the gas it lacks from your connected wallet, then has
`P''` send the funds there (path (a), step 4a). That links `P''` to your wallet. To move them
without that link: they are yours, recoverable from your keys alone:

1. `xsc scan` lists every `P''` hop with a balance (step 2), with its `ephemeralPubKey` (`R''`).
2. Move each one as an `eip7702` payment: path (a) (step 4a) with a little ETH for gas **from a
   source unlinked to you**, or path (b) (step 4b) through a bundler and paymaster that will
   sponsor it. Send each to its own fresh destination (step 3).

## 3. Choose a destination

Send each payment to its own fresh address. Claiming several payments to one address, or back
to back, links them on-chain. Your main wallet as destination links the payment to you.

`--to restealth` does that for you: it pays the payment's restealth destination `P''`, as the
Xochi app does. The tool refuses unless your keys recover `P''`, and `scan` finds it later.

## 4a. `eip7702` payment, path (a): `P'` sends it itself

`P'` is an ordinary EOA, so it can send `transfer()` once it holds a little ETH for gas. No
bundler, paymaster or delegation.

```bash
xsc claim eoa --rpc "$RPC" --chain-id 8453 \
  --stealth-address <stealthEOA> --ephemeral-pub <ephemeralPubKey> \
  --token <token> --to <fresh destination>
```

It prints `fundWei`, the ETH `P'` needs (gas, plus the L1 data fee on Base). Send that to `P'`
**from a source unlinked to you**: a privacy-pool withdrawal or a fresh exchange withdrawal, never
your main wallet. Then run the same command with `--broadcast`. A little ETH may stay in `P'`.

## 4b. `eip7702` payment, path (b): gasless UserOp

`P'` signs an EIP-7702 authorization delegating itself to the pinned Simple7702Account
(`0xe6Cae83BdE06E4c305530e199D7217f42808555B`) and an EntryPoint v0.8 UserOp calling
`execute(token, 0, transfer(to, amount))`. Any ERC-4337 bundler sends it; any ERC-7677 paymaster
can pay its gas.

```bash
xsc claim userop --rpc "$RPC" --chain-id 8453 \
  --stealth-address <stealthEOA> --ephemeral-pub <ephemeralPubKey> \
  --token <token> --to <fresh destination> \
  --bundler "https://api.pimlico.io/v2/8453/rpc?apikey=…" \
  --paymaster "https://api.pimlico.io/v2/8453/rpc?apikey=…" \
  --paymaster-context '{"sponsorshipPolicyId":"…"}' --broadcast
```

- The first op from `P'` carries the authorization (the 7702 tuple, `chainId` = the payment
  chain, never 0). Later ops from the same `P'` carry none.
- Before signing, the tool checks the op as the Xochi app does: pinned delegate, the payment's
  chain, sender `P'`, the exact call, a paymaster.
- **Front-run.** Someone who copies your tuple and lands it first only delegates `P'` to the
  pinned code. The bundler then refuses your op ("nonce does not match"). Run the same command
  again: the new op has no tuple and pays the same destination.
- After the claim `P'` stays delegated to Simple7702Account. That is harmless.
- Pinned chains: 1, 8453, 42161 and 84532 (`@xochi/client` `TRUSTED_7702_DELEGATES`). Any
  other chain refuses this path; use path (a).

## 4c. `simple_account` payment: be your own bundler

The funds sit in a counterfactual SimpleAccount owned by `P'`. With an EOA **unlinked to you**
that holds a little ETH:

```bash
export FUNDER_KEY=0x…   # the unlinked EOA's key
xsc claim legacy --rpc "$RPC" --chain-id 8453 \
  --stealth-address <stealthEOA> --ephemeral-pub <ephemeralPubKey> \
  --account <account> --token <token> --to <fresh destination> \
  --funder-key-env FUNDER_KEY --broadcast
```

It sends `EntryPoint.depositTo(account)` (the op's gas prefund), then `EntryPoint.handleOps([op],
funder)`, where the op deploys the account on first use and transfers the funds. Without
`--broadcast`, pass `--funder <address>` and it prints both transactions. The funder gets the
op's gas back as beneficiary; unused prefund stays as the account's EntryPoint deposit. Gas
limits are fixed and generous (`--verification-gas`, `--call-gas` override them).

## 5. Last resort: L1 forced inclusion

If a rollup sequencer refuses your transactions, force them in from Ethereum. It is slow and
costs L1 gas. Both are sent **from `P'` on Ethereum mainnet**, so `P'` needs mainnet ETH from an
unlinked source; no new address is linked to the payment.

- **Base (8453).** `OptimismPortal.depositTransaction(token, 0, gasLimit, false, transfer(to,
amount))` at `0x49048044D57e1C92A77f79988d21Fa8fAF74E97e`. A deposit from an EOA executes on
  Base from the same address, so it is `P'` calling `transfer`. Base must include it within the
  sequencing window (12 hours).

  ```bash
  xsc force-include --l1-rpc "$ETH_RPC" --chain-id 8453 \
    --stealth-address <stealthEOA> --ephemeral-pub <ephemeralPubKey> \
    --token <token> --to <fresh destination> --amount <amount> --broadcast
  ```

- **Arbitrum One (42161).** Build and fund the path (a) transfer on Arbitrum first (`claim eoa`,
  no `--broadcast`; fund `P'` on Arbitrum for its gas), then send its `signedTx` through the
  delayed inbox, `Inbox.sendL2Message(0x04 || signedTx)` at
  `0x4Dbd4fc535Ac27206064B68FfCf827b0A60BAB3f`:

  ```bash
  xsc force-include --l1-rpc "$ETH_RPC" --chain-id 42161 \
    --stealth-address <stealthEOA> --ephemeral-pub <ephemeralPubKey> \
    --signed-tx <signedTx> --broadcast
  ```

  If the sequencer has not included it after the force-inclusion delay (about 24 hours), anyone
  may call `SequencerInbox.forceInclusion` (`0x1c479675ad559DC151F6Ec7ed3FbF8ceE79582B6`); the
  Arbitrum SDK's `InboxTools.forceInclude` builds that call.

## Not covered yet

- Native ETH payouts. Riddler pays only tokens.
