# Changelog

The issuer is private and never published; ansible-riddler pins it by commit.

## [Unreleased]

### Fixed

- A landed root publish (receipt status 1) is read back at the receipt's block before the issuer answers. A load-balanced public RPC (ethereum-sepolia-rpc.publicnode.com) can route the read to a node that has not seen that block, so it is read up to 5 times over 10 s (`READ_BACK_DELAYS_MS`), each retry logged as `publish_read_back_retry` with `chainId` and `root`; the request fails (`publish_read_back_failed`) only when every read is stale.
