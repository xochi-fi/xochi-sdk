# Stealth keys, destinations and the zk.money rail

## Stealth keys

Stealth secret keys live only in memory and are scoped to the wallet: one
address on one connector. They survive a network switch; an address change,
connector change, reconnect, disconnect or reload locks them and zeroes their
bytes. They derive from one signature, taken through wagmi's config-level
`signMessage` so no hook or query state keeps it, and only if it recovers to the
connected address (contract-wallet signatures are refused on every connector).
The Claims tab has one single-flight action that signs in (if needed), then sets
up or unlocks the keys with a wallet signature (if needed), then scans, so a scan
never runs keyless. With a wallet session it shows what the wallet's claimable
settlements hold ("4.98 DAI waiting on Base") before any key signature, from data
the client already receives; without one, it offers the sign-in. Registering the
meta-address on-chain is only for receiving from others; claiming does not need
it. After a stealth swap settles with the keys unlocked, the receipt claims in
place only the payment that is exactly that swap's payout (chain, token and
amount); anything else is claimed from the Claims tab.

Once a scan has run, "N claimable" (tab, Activity, assets strip, nudge) counts
the scan's rows that a sponsored claim can still be tried for
(`actionableClaims`), not the server's settlement rows: dust below the announced
amount, already-claimed rows, rows whose balance could not be read and rows the
service refused for good are not counted. A refusal for good (no record, or a
permanent `error_category`) is kept per source for the scanner authority
(`claimBlock`); the row names it and links the standalone claim guide, and claim
all skips it. Before prepare, the plain Claim path runs the review's checks: a
source shared with another scanned payment, or a live balance below the
announced amount, is refused without spending a sponsorship.

A sign-in requested from Claims scans only after explicit authentication has
produced the current scanner authority. Wallet, chain, connector or session
changes cancel that requested scan. A connector change or reconnect also cancels
an in-flight Stealth setup and releases its busy state; deriving replacement keys
still requires a new explicit wallet signature. Late replies cannot replace newer keys.

With `stealthIdentityV2Live` on (off by default), a wallet with no Stealth identity
on this device is never asked for that signature: setup creates a random identity
sealed under a passkey, and later setups unlock it with the passkey alone. A
wallet this device knows from v1 keeps the signature, for its existing payments.
Design and open items: [stealth-identity-v2.md](./stealth-identity-v2.md).

Provider teardown revokes pending key setup and zeroes retained secret buffers. Abandoned sign-in callbacks cannot prompt, verify or store a session after their caller loses authority. Effect reactivation does not itself sign; a same-wallet reconnect requires fresh explicit key setup.

## Live Stealth destinations

Selecting Stealth is navigation, not wallet setup or signing consent. Before Stealth is selected, the panel names the live Stealth networks its picker would offer for the selected source; that line is guidance only and never grants route eligibility. Before an amount is entered, receive choices come from exact live routes for the selected source, independently trusted factories and host constraints. Unsupported explicit presets remain visible with guidance; they do not silently become Public or another token. Public selection keeps its existing catalog and repair behavior.

When a live chain requires a different receive asset, choosing that chain opens its eligible asset picker without changing either leg until the user selects the asset. Unlaunched Shielded destinations and the Public-only zk.money rail are excluded from Stealth choices. Switching out of zk.money clears its tag and quote, not the source leg. Quotes and execution retain all existing amount, authorization and signing checks.

## Tron USDT to zk.money

Offer this rail only when the live producer explicitly advertises the exact
Tron USDT to `zk_money` DAI route. Its settlement endpoint is a public Ethereum
DAI payout to the address resolved for the zk.money tag, funded by a public
manual TRC-20 send. Subsequent zk.money/Aztec credit and shielding are separate;
the local verification does not demonstrate funded end-to-end credit.
This does not enable native Shielded or Stealth funding.

Reservation requires explicit user action and matching wallet-bound sign-in.
The service signs the deposit attestation; the client verifies it against the
host's independent signer pin. EVM-owner authentication may require a wallet
signature. The manual TRON send does not use an EVM token-pull/permit signature.
Keep the allocation key on identical retries after unknown results; edits to
tag, refund, owner or trade terms revoke it. Verify deposit instructions against
the independent signer pin before display. History preserves the original tag
as display metadata, not signing authority, and re-verifies stored deposits on
resume. A refreshed or withdrawn route cannot relabel an already-issued order.
No new storage namespace/version or persisted secret key is introduced.

Server-only history does not contain the original refund address or deposit
attestation. Retry is a new order: review and re-enter its refund destination
when local recovery data is unavailable. Never reconstruct funding instructions
from history metadata.
