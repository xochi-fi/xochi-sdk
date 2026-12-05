# Releasing @xochi/widget

## Release state

The ramp release candidate pairs `@xochi/widget@0.1.0` with
`@xochi/widget-lib@0.6.0`, `@xochi/client@0.2.0` and the existing
`@xochi/signer@0.9.0`. A hosted shell serving ramps must mount at least widget
`0.1.0` at `/embed` and mount the configurator from that same exact package
version. Upgrade the hosted frame before enabling ramp entry points in hosts,
and use loader `0.6.0` or a compatible later loader. The bridge stays on protocol v1.

From the SDK root, rehearse the release with local package tarballs:

```sh
npm ci
npm run build
node scripts/verify-widget-consumer.mjs
```

This installs the signer, client, loader and widget tarballs into a scratch
consumer. It uses anonymous public npm resolution for external dependencies,
with the documented npm WalletConnect overrides and no workspace links. It
requires zero React peer problems, checks exports and strict declarations,
and builds the widget and the wallet-free configurator from their public entry points.

After release approval, publish the prerequisites from the reviewed main commit.
Push `client-v0.2.0` first and wait for `@xochi/client@0.2.0` to resolve from
the public registry. Then push `widget-lib-v0.6.0` and wait for
`@xochi/widget-lib@0.6.0` to resolve. The signer is already public at
`0.9.0`. Verify the widget against these exact public registry versions before
publishing it as `widget-v0.1.0`:

```sh
npm run check:redistribution -w @xochi/widget
npm run check:published-dependencies -w @xochi/widget
node scripts/verify-widget-consumer.mjs --published-dependencies
```

Published-dependencies verification checks registry tarball integrity, React peer
compatibility and the configurator's wallet boundary. Both verification modes
exercise the package installation and build without attempting a live trade.

The packed widget passes strict TypeScript checking without loading Peer SDK
declarations. Its discovery and unsigned maker ports use widget-owned types.
The runtime remains pinned to `@zkp2p/sdk@0.15.0-rc.11`. The rc.12 tarball still
contains unresolved `./types` imports in its ESM declarations.

The documented WalletConnect 2.26 overrides clear the React 19 release gate.
The release decision accepts WalletConnect 2.26 for now. Review of the Reown
license remains an open legal item outside this release gate.

## Release privacy inspection

`src/ramp/privacy.test.tsx` drives Buy (completion, Peer sign-in required, a
raw provider error, in doubt across a reload), Trade/Cash out (partial fill
to delivery, a lost deposit hash across a reload, a mixed fill-and-return) and
Send/Stealth to someone else's meta-address inside a scripted host frame. It
records every `postMessage` to the host, all `localStorage` and
`sessionStorage`, every console call and every Xochi API request other than
the quote a flow needs, and asserts none carries a payee handle, provider
deposit or intent id, proof or session material, a raw provider error, a
signature or calldata, or the recipient's meta-address. It also asserts one
`ramp:started` per operation across reloads.
