# Changelog

The issuer is private and never published; ansible-riddler pins it by commit.

## [Unreleased]

### Fixed

- A landed root publish (receipt status 1) is read back at the receipt's block before the issuer answers, retried while a lagging RPC node answers stale; README "Rules", "Publishes confirmed on chain". Stale reads alone never fail the request.
