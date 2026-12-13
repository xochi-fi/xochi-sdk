# xochi-sdk

[![CI](https://github.com/xochi-fi/xochi-sdk/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/xochi-fi/xochi-sdk/actions/workflows/ci.yml)

TypeScript packages for building on Xochi: ERC-8262 ZK compliance proofs, provider attestations, the trade API client and widget, intent signing, and the wire contract.

## Packages

| Package                                                      | npm                                                                                                               | What it is                                                           |
| ------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| [`@xochi/sdk`](packages/sdk/README.md)                       | [![npm](https://img.shields.io/npm/v/@xochi/sdk)](https://www.npmjs.com/package/@xochi/sdk)                       | Generate and verify ERC-8262 ZK compliance proofs; tiers, XIP-1/2    |
| [`@xochi/provider`](packages/provider/README.md)             | [![npm](https://img.shields.io/npm/v/@xochi/provider)](https://www.npmjs.com/package/@xochi/provider)             | Provider attestations for the signed circuits; reference daemon      |
| [`@xochi/client`](packages/client/README.md)                 | [![npm](https://img.shields.io/npm/v/@xochi/client)](https://www.npmjs.com/package/@xochi/client)                 | Trade API client: transport, trade state machine, fund-safety checks |
| [`@xochi/signer`](packages/signer/README.md)                 | [![npm](https://img.shields.io/npm/v/@xochi/signer)](https://www.npmjs.com/package/@xochi/signer)                 | Network-free EIP-712 signing and pre-sign checks for Xochi intents   |
| [`@xochi/widget-lib`](packages/widget-lib/README.md)         | [![npm](https://img.shields.io/npm/v/@xochi/widget-lib)](https://www.npmjs.com/package/@xochi/widget-lib)         | Embed the Xochi widget in an iframe with an EIP-1193 wallet bridge   |
| [`@xochi/widget`](packages/widget/README.md)                 | [![npm](https://img.shields.io/npm/v/@xochi/widget)](https://www.npmjs.com/package/@xochi/widget)                 | The complete React trading widget and configurator                   |
| [`@xochi/spec`](packages/spec/README.md)                     | [![npm](https://img.shields.io/npm/v/@xochi/spec)](https://www.npmjs.com/package/@xochi/spec)                     | Protocol spec, wire contract and conformance vectors                 |
| [`@xochi/recipient-core`](packages/recipient-core/README.md) | [![npm](https://img.shields.io/npm/v/@xochi/recipient-core)](https://www.npmjs.com/package/@xochi/recipient-core) | Platform-neutral OXDAI recipient core and fund-movement journals     |
| [`@xochi/solver-sdk`](packages/solver-sdk/README.md)         | unpublished                                                                                                       | Maker-side sealed-bid RFQ SDK; ships when the solver panel opens     |

Not on npm: [`@xochi/issuer`](packages/issuer/README.md) (testnet credential issuer, Docker image), `@xochi/reference` (test fixtures), the `xochi-conformance` runners ([Python](runners/python/README.md), [Go](runners/go/README.md), [Rust](runners/rust/README.md)) the [recipient CLI](tools/recipient/README.md) and the [stealth self-claim CLI](tools/stealth-claim/README.md) ([guide](docs/guides/claim-without-xochi.md)).

## Install

```bash
npm install @xochi/sdk viem        # ZK compliance proofs
npm install @xochi/client          # trade API client
npm install @xochi/widget-lib      # embed the widget
```

Each package README lists its peers and runtime requirements.

## Quick start

```typescript
import { ERC8262Prover } from "@xochi/sdk";
import { BundledCircuitLoader } from "@xochi/sdk/node";

const prover = new ERC8262Prover(new BundledCircuitLoader(), { client: publicClient });
const result = await prover.proveCompliance({
  score: 25,
  jurisdictionId: 0,
  providerSetHash: "0x14b6becf...",
  submitter: account.address, // the on-chain msg.sender
});
await prover.destroy();
```

More: [`@xochi/sdk` quick start](packages/sdk/README.md#quick-start), [embedding the widget](packages/widget-lib/README.md#usage), [the trade client](packages/client/README.md#transport).

## Three kinds of signing

- **`@xochi/signer` moves funds.** It signs the taker's intents and origin pulls and checks every quote first.
- **`@xochi/provider` moves no funds.** It signs a compliance-data provider's risk signals and credential roots for the ERC-8262 signed circuits.
- **`runners/*` are CI byte-parity runners**, not production code.

## Development

Node 22.12+. `npm ci && npm run build && npm run typecheck && npm test` runs every workspace; add `-w @xochi/<name>` for one. Repo rules: [CLAUDE.md](CLAUDE.md). Vector authority: [`@xochi/spec`](packages/spec/README.md#who-is-authoritative).

Changelogs live in each `packages/<name>/CHANGELOG.md`. Security: [SECURITY.md](SECURITY.md). License: [MIT](LICENSE).
