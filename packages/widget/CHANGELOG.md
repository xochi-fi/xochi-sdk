# Changelog

## [Unreleased]

### Fixed

- A quote refused as too large offers no smaller amount when its USD limit is above $1 million. The widget used to ignore that limit and size the amount from the token limit alone. A zk.money send still uses its own 4,900 DAI cap.

## [0.23.1] - 2027-01-02

Pins `@xochi/client` 0.18.0, which refuses late signatures and expired orders.

### Fixed

- After a wallet change, a late Stealth sale result no longer shows in the next wallet.

## [0.23.0] - 2027-01-01

### Added

- Cash out on a Stealth payment held as USDC on Base: pick Revolut, Zelle or Chime, type the payout name, hold to cash out. The private address itself sells on Peer; the connected wallet signs nothing and is never sent to Peer. The fee comes out of the USDC, and a little stays at the address to pay for a withdrawal.
  - Before the private key signs, the whole operation is checked against the terms on screen: Peer's escrow, amount, payout hash, app, currency, rate, fee, and no change of delegate (`src/lib/heldMove/cashout.ts`). For Revolut, the payout hash Peer answers must be the typed tag's own, as in the public Cash out (`registerPayee`).
  - An open sale shows in Stealth funds and the claims list as "Selling", found and followed in Peer's escrow on chain, so it is there after a reload or on another device, and while the solver's switches are off. Peer is not contacted for it, and Withdraw (or "Stop selling" while a buyer pays) works while Peer's index is down. After a reload, a partly sold sale shows what is left of it. Withdraw returns the unsold USDC to the same address, where Send still works. "Sales not checked." says when the chain could not be read, so a sale may be missing. While a sale is known to be open and can be withdrawn, nothing is sent from its address, and the row says "Stop selling first.": a Send moves everything there, and "Stop selling" is paid from it. A sale search that runs or fails never holds a Send, only Cash out.
  - "All sales to this account are publicly linked." lights up briefly when the solver says that another address already listed the payout account (`payeeSeen: "elsewhere"`); with reduced motion it stays lit instead. Nothing moves, and the sale is never held back.
  - No second cash-out is offered while an unanswered first one can still land (rules: `src/lib/heldMove/flow.ts`).
  - Off until the solver's `/capabilities` sets `heldCashout` with `heldCashoutTerms` (its apps, smallest and largest sale, buyers per sale, rate band, fee limit and the amount left behind); `heldCashoutWithdraw` with `heldCashoutWithdrawTerms` (its fee limit) keeps withdrawals on when new sales are off. No limit is kept here: both are read again, past the HTTP cache, before a sale or a withdrawal is quoted (`useCapabilities().readNow`). A fee a little over the limit last read makes it read them once more before refusing.
  - USD sells at 1, and only while that is in the server's band around what Chainlink's USDC/USD feed says, read through Peer's adapter (`src/ramp/peer/oracle.ts`).
  - A staging build (`deployment: "staging"`) sells only on Base Sepolia, in USD, in Riddler's own copy of Peer's escrow, and reads its sales from that escrow alone; every other build sells only on Base. The addresses for each chain are one table (`src/ramp/peer/cashoutMarket.ts`). Where the solver serves its own (`heldCashoutMarkets`) and they differ, Cash out is off; Withdraw is off only when the escrow or USDC differs.

### Fixed

- A sent Stealth payment settles from its nonce and balance read at one block, and stays "Sending" for the page when the browser's storage is full or blocked.
- Cash out: a sale with a buyer's expired reservation is read again instead of failing. Peer counts the expired amount as available, which the check refused.

## [0.22.1] - 2027-01-01

Pins `@xochi/client` 0.17.0 for the read-only `USDC_E_ADDRESSES` export.

### Fixed

- Stealth claims now count as settled only when the matching operation succeeds. The widget rechecks balances for older claims marked settled on bundle success alone and retries unreadable balances.
- Cash out checks Base Ambire escrow receipts. If the original order cannot be verified after reload, the receipt is read-only. Check status never resends it.
- Cash out can verify supported Base smart-wallet USDC approvals. Check status reuses the saved transaction hash. Recovered approvals wait for an explicit deposit click.

## [0.22.0] - 2026-12-31

Pins `@xochi/signer` 0.19.0, `@xochi/client` 0.16.0 and `@xochi/widget-lib` 0.19.0.

### Added

- Ramp shows a still dot while a payment needs attention. In classic it points to Trade, then to Buy or Cash out inside. A screen reader announces the first issue. Returning with the same wallet restores saved unconfirmed payments without changing stored receipts.
- GBP is a display currency, and the default in the United Kingdom, Jersey, Guernsey and the Isle of Man: the account overview and the swap confirmation read "£1,234.50". Its rate is the feed's tGBP price; with none, or an old one, they stay in USD.
- Cash out has a slider under its amount, in place of `Max`: from 1 USDC to the balance, or to the cash-out limit if that is lower. Nothing is read while it is held; one estimate is read on release. It shows once the balance is known and is over 1 USDC.
- Send has the same slider under its amount, in place of `Max`: from 0 to the exact balance. The balance is now beside the "Amount" label, to two decimals as on Swap.
- Trade has the same slider under its amount, in place of `All` (`Max` in the classic look): from 0 to the exact balance. End and the balance `Max` fill every token decimal. While it is held no quote is asked for and the last one stays, dimmed; letting go asks once. It is off at 0 for an empty or unknown balance, and absent without a wallet or with the amount locked by the host.
- Wrap and Unwrap have the same slider under their amount. The balance there is text; it used to be a button that filled the amount.
- Claim and Send show when a Stealth payment is waiting for confirmation, when it was last checked and how to retry. A verified claim remains available if a different balance read fails or the announcement page is full. Before releasing, verify that the production API returns explicit finality for verified announcements with `includePending=1` (xochi-fi/xochi#1166).
- Activity shows confirmed Stealth claims for the current wallet session only. Changing wallets, disconnecting or signing out clears these receipts (item 274).

- With `longTailOriginsLive` on, a firm long-tail sale paid in WETH can be picked, quoted and confirmed, public or Stealth (item 664), without `ethDestinationsLive`. Picking the token to sell sets WETH as the token to receive; picking WETH never changes what is paid. It needs `longTailDeployment`: without it, or when the matrix advertises a seller window that deployment does not pin, no firm long-tail sale is offered. Needs the `@xochi/client` release with the matching route model.
- With `longTailOriginsLive` on, a MAGIC sale shows its symbol and amount in Activity, Retry rebuilds it, and a reload reopens it. MAGIC also shows in the wallet balance lists; tapping it there pairs it with WETH. With the setting off it appears nowhere.

### Changed

- Candidate D: the value under each amount on Trade is in the display currency ("≈ €3,200.00"), as in the token picker; it was always dollars. When the value would round to zero both read "<€0.01". With no live rate both are in dollars. Limits and minimums stay in dollars.
- Candidate D: a row of the token picker shows the balance over its value in the display currency, "--" without a live price, in place of "Balance 2,349 USDC". The networks' marks are under the symbol, in place of the token's full name (still searched and read out). A token on one network shows its short address there, and every address, there and on the network step, has a button that copies it whole. Rows start at 52 px and grow when the balance needs another line. Left and Right move between a row and its copy button. The arrow keys keep their row when balances arrive and the rows move.
- Candidate D: searching the token picker by a token's name shows that name beside the symbol ("ZCHF Frankencoin"). Searching by symbol or address does not.
- Candidate D: hovering a copy button in the token picker shows the whole address it copies.
- Candidate D: the token picker's network step has Back, the token and the search on one line, leaving more room for network rows. "Select Network · From" and the token's full name are gone from it. The step is still read out as "Select Network, From".
- Candidate D: when the browser refuses a copy in the token picker, the whole address shows in that row, selected, ready to copy by hand. It stays until the next press elsewhere. A refused copy used to show nothing.
- In short classic embeds, Wallet preferences sits beside the tabs as a wallet icon.

- Transfer groups Wallet and Stealth funds beside Send and Receive. Below 424 px Wallet uses its icon alone. Its accessible name stays the same.
- In the classic look, Transfer shows the recipient and privacy details above the amounts. Opening fees replaces the amounts with a payment and refund summary. Long recipient names open on a tap, including on Public review.
- In the new look, a narrow Shielded Transfer quote with the widget wallet uses two fewer pixels above the recipient.

- Bridged USDC appears as `USDC.e`. Token search accepts both `USDC.e` and `USDC_E`.
- Candidate D: Trade's From and To cards are shorter. A balance too long for its line loses its symbol or the word "Balance:", never a digit.
- Candidate D: Trade with its slider is no taller than before on a phone. A swap the loss check stops and an amount under the minimum order fit a phone's 542 px frame and a 1280 by 720 desktop, Shielded too, and so does nearly every ordinary quote. With the Trust line, a Stealth swap to an entered recipient and some approvals do not, by up to 30 px. An amount the venue refuses as too small fits both without the Trust line; with it, it is over on a phone by up to 31 px. USDT on Tron, a MAGIC sale or a thirteen-digit amount to an entered Stealth recipient, and Transfer's quote page do not always fit.
- With an amount over the balance, Trade's main button reads "Max"; it read "Use max (2.61 USDC)". A screen reader hears the amount: "Max: 2.61 USDC". Over both the balance and the most the route fills, one `Max` shows, for the smaller of the two.
- Candidate D: Trade's high-fee review leaves out "You receive", which To shows just above it, and "You pay" unless From does not show that amount. The classic look still shows both.
- Candidate D: both dollar values on Trade stay from 1,000 up. To's was missing there, and From's once the whole balance was filled in.
- Candidate D: Trade's Shielded quote is what zk.money takes and the fee, with one (i), "About Shielded", for the rest: what is hidden, that the entry is visible on Ethereum, and the rate. `Create account` returns when the tag is not found. "@alice receives 19.9 DAI" is gone: "To" shows both. A refused quote reads 0; it read "—".
- Candidate D: a quote's lines give way whole, never cut, and are still read out. A phone says "Fee" for "Fee (incl. network)". "Payment: Gasless", "Goes to your one-time stealth address." and, with no room, the dollars after a percentage are gone. A Shielded quote with a warning has its fee on the warning's line. In "To", a balance or dollar value with no room beside the timer is read out and not shown.
- Candidate D: a failed quote is retried in one place, the main button: `Retry`, `Retry lookup`, or `Retry in 12s` while the venue asks to wait. It read "Quote failed", with a small `Retry` above it. Where that button has another job (`Max`, `Connect wallet`), the small one stays by the message. A message no longer adds "Try again shortly." or the like, and an unsupported route says what it takes, without a title over it.
- Candidate D: an amount the venue refuses as too small is raised on the main button, `Increase to at least $15.00`. It read "Quote failed", and the message held that button. Under `Connect wallet` it stays in the message.
- Candidate D: that increase is not offered when the wallet is known to hold less than the amount it would fill in.
- Candidate D: Transfer's quote page has the same short rows on a desktop as on a phone. The widget's own wallet button is on the page's "From" line, at every width, in place of above the tabs.
- Candidate D: on phones 370 to 400 px wide the amount, the fee and the main button have more room around them.
- Candidate D: a declined Stealth set-up shows its answer until the next press, which brings the warning back before the wallet asks. A failed sign-in for a high fee stands in the review's title.
- Candidate D: a swap the check against a loss of over 50% stops says why in the quote's card, with the fee, in place of a box of its own. The rest of the quote is behind its (i) or back once the quote can be used. "Increase the amount." shows only before a wallet connects.
- In both looks, Swap and Transfer name network costs only when the stated fees account for more than half the loss. A stopped quote uses the market loss. Other stablecoin quotes use the shortfall against par.
- Candidate D: an amount under the minimum says "Minimum order is $25." under the amount, once, in place of "Outside limits" and a box. The main button reads "Adjust amount" there after a failed tag lookup too; it read "Retry lookup".
- Trade's recipient address field, for a token on a network the wallet has no address on, no longer says "Paste the receiving address." under it.
- The classic look's `Send` tab reads `Transfer`, as Candidate D's does. Its id, `send`, and every URL parameter and event are the same.
- Send picks its token and network with Swap's own selector and picker, in the amount field. The separate network row and its label ("Network", "Pay from") are gone. The tokens and networks offered are the same; the picker now also shows balances and lists held tokens first, as on Swap.
- Send from the wallet is redrawn, the same in both looks. The `To` field shows whom it found, with the address that will be paid; what the lookup says ("Looking up…", "Not found", "Paste into To directly") is on the "To" line, and `Retry` is in the field. `Wallet` and `Stealth funds` are beside Send and Receive. With the slider, recents and any one refusal the form fits 344 x 542.
- `Send` and `Receive` are the first line of Send's card, the chosen one underlined, in place of a boxed switch, the same in both looks. The line keeps its place and size on Receive. On Send's quote the way back is in its place.
- Classic, on frames of 400 px or less: the tabs start 12 px higher on every tab, the space Send needs on a phone.
- Send marks what `To` takes with logos in place of a sentence: ENS, .wei, .gwei, zk.money and Stealth addresses, only those that the host, token and network take. Their names open with the empty field or under a mouse, and a screen reader hears them with the field.
- Send says "Recipient hidden, entry visible" for a Shielded send.
- Send gives one reason at a time when a recipient can't be paid, in the error colour, and leaves out what does not matter until it clears. It is read out with the recipient, as one message.
- With Stealth, Send and its quote show the recipient's Stealth address. They showed the public one after `Send with Stealth`.
- Send's review shows the recipient once, with its copy button, and "First time sending here". An amount is set smaller only where it is wider than its line.
- Recent recipients, in Send and in Swap's recipient sheet, are one row that scrolls sideways, at every width and in both looks. A recipient is its name alone, shown in full (one that would hide the next recipient is cut with "…"); its address is still read out and shown on hover. One saved from an address shows the address. Keyboard focus brings a recipient into view, and with a mouse an arrow at each end that has more moves the row.
- Buy ignores a host `fiatCurrency` it cannot take: it opens in USD, as for a host that passes none. Cash out still opens in the host's EUR or GBP.
- Cash out and Buy: a fiat figure has two digits of cents ("≈ 3.90"), or none when whole ("≈ 5"): Cash out's payout, `Minimum` and order card, and Buy's exact quote and fiat fees under the (i).
- Swap’s live values and market line use rates up to 45 minutes old, up from 30.
- A missing price reads "--". With no live feed, a missing expected price also hides the total. With a live feed the total adds only priced holdings. Dollar coins still count as $1.
- Swap and Transfer compare whole units at entry and confirmation. A loss of exactly 50% passes. Above that, the warning says "Amount too small" when fees account for most of the loss and "Rate too low" otherwise.
- The same token on two networks is checked for a loss of over 50% without a rate, so also while the price feed is down.
- The check against signing at a loss of over 50% takes a rate up to 5 hours old, for every token. It had none for RAXOL 43% of the last 30 days. On Swap, the value beside each amount and the market line keep the 45-minute limit. A quote that pays out nothing is blocked too.
- Cash out opens in the link’s currency or the display currency when supported (USD, EUR or GBP), otherwise USD. After an amount or app is chosen it ignores display changes. Buy stays in USD.
- When no app pays the amount in the display currency and one pays USD, Cash out can switch to USD. It highlights the currency and any changed app for a second. A link’s `fiatCurrency` or a “Receive in” choice prevents the switch.
- A long-tail preview paid in WETH no longer needs `ethDestinationsLive`.

### Fixed

- The final review shows the full amount you pay, continuing on a second line when needed. A positive payout below 0.000001 reads `<0.000001`.
- The received amount stays with its token icon in the final review.
- Classic Transfer shows the cost warning once when costs stop a quote.
- In classic Transfer, a failed sign-in replaces the high-fee review title so the buttons stay in place.
- Compact headers reserve 272 px for the tabs only when all four tabs are present.
- In the new look, short phone frames with the widget wallet reclaim the gap above the recipient throughout Transfer’s high-fee review.

- Activity shows `Pending` for a completed Buy while a follow-on step is still open. The amount paid stays visible.
- Swap keeps the privacy choice after a Transfer quote and clears the amount and recipient. Shielded asks for a fresh tag. Reloading starts from the page defaults.
- Public gets a brief highlight when Swap automatically switches from Stealth to Public after checking routes.
- Tapping the highlighted Stealth option confirms that choice even while routes are loading.
- Once the wallet UI has loaded, Swap keeps the main button in place through the route check on a supported default opening. Screen readers still announce the check.
- An order minimum that is not a whole dollar shows its cents: "Minimum order is $0.25." It was rounded to a dollar, so it would have read "$0".
- Candidate D: a screen reader hears a failed quote and its wait once. A failure was not announced. The main button keeps keyboard focus while its retry runs.
- A swap refused for its costs shows "High fee for this small transfer" when a larger amount was quoted before it. It said "Amount too small", and the fee could not be accepted.
- Swap no longer pays the public address of a name whose Stealth address cannot be read. The recipient sheet says "Can't pay this address.", and trying such a swap again asks for another recipient.
- "First time sending here" can no longer be missed: the review shows it too, and with Stealth, which has no review, it stays on the form while `To` is typed in.
- A balance under 0.01 reads "<0.01" on Swap, on both sides and for a recipient, and in the tokens Cash out offers to swap to Base. It read 0.
- Send from the wallet no longer pays the public address of a name whose Stealth address cannot be read. It says "Can't pay this address.", as sending Stealth funds already did.
- Cash out checks that the deposit receipt was saved before asking the wallet. If that fails, no deposit is requested. After a successful release, the same order shows “Deposit not sent.” A USDC approval may already have gone through.
- A frame that asks for Candidate D on a deployment that shows classic, as xochi.fi's pages do, is Candidate D on every screen. Buy's and Cash out's payment apps, Send with its token picker, Swap's zk.money button and Activity's history still showed classic, and bug reports said classic. A frame without tabs (`layout=swap`) now gets the look it asks for too. A frame that does not ask is unchanged.
- Claims opened in a new tab keeps the `presentation` its frame was given, as it keeps the theme. A frame opens Claims this way when it has no tabs (`layout=swap`) or its `tabs` leave Claims out.
- Activity no longer labels a swap Public when its settlement mode is missing. Known settlement modes keep their labels.

- A capabilities refresh that leaves the open route unchanged keeps the confirm sheet, the quote and the wallet signature. They are dropped when the route is gone, or when its quote kind, execution, modes, assets, settlement or, on a long-tail sale, seller windows changed; the confirm sheet then closes.
- A quote refused without a reason shows "This trade could not be quoted." without Retry; it used to show "Quote expired", "Request a new quote" and Retry. Needs the matching `@xochi/client` release.
- A zk.money send over the limit reads "Maximum 4,900 DAI per send."; it read "Quote expired" with Retry. With an expanded route setting on, a route that needs a wallet reads "Connect a wallet to quote this route" without one, and has no Retry; it read "Quote expired" too. Both need the matching `@xochi/client` release.
- Shielded says the same when the venue's own limit refuses the amount first, at that limit or over it; it said "Amount too large for this route." Trade never suggests an amount over it.
- An unset `longTailSellers` no longer drops every seller pinned for `longTailDeployment`; `{}` still trusts none.
- With an expanded route setting on, a quote from Tron works against a 0.15 matrix, and an ordinary route shows an indicative payout before a wallet connects. Both need the same `@xochi/client` release.
- `Confirm` on a swap whose quote refreshed to a loss of over 50%, or to a payout of nothing, while its review was open signs nothing. The review closes and the page says why.
- `Confirm` on a swap signs only the quote its review shows. A press in the instant between a newer quote's arrival and its drawing signs nothing; the next press signs the one shown.
- In the candidate-d look on phones (400 px and narrower), the quote's rows are closer together, so a quoted long-tail sale fits 344x542 without scrolling unless a balance is very long. To make that room, every Stealth quote there, long-tail or not, no longer shows "Goes to your one-time stealth address." or "Goes to the recipient’s one-time stealth address."; screen readers still read them.
- With `longTailOriginsLive` on, a host whose `sellTokens` names only a long-tail token is held to that list. The list was ignored, so any token could be sold.
- "Increase to at least $190.00" is not offered when that is over what the route, or any order, may be worth. The refusal still shows. The amount is up to whole cents, the same on the button and in the field.
- A payout too small to show reads "<0.000001" everywhere, as on the high-fee card. It read "0" in the receive field, the quote, the confirmation, the deposit screen and Activity.
- A refused amount says "This site sets the amount." only where the site locks it. Every amount refused as too small on Transfer said so.
- Cash out in EUR or GBP: `Minimum` names its currency ("24.50 EUR").
- The classic look: a swap stopped for its rate no longer says that most of the loss is network cost.
- The classic look, light theme: Swap's main button, and every button drawn like it, stays readable under the mouse. Its text turned white on cream.

## [0.21.0] - 2026-12-27

### Added

- Cash out pays EUR and GBP as well as USD on Revolut, and pays all three on Wise. The currency choice sits beside the payout and always lists all three; picking one the app does not pay switches to an app that does. Buy stays in USD.
- Wise is a payout app: it asks for the Wisetag (with or without the @) instead of an account email, says "Use your Wisetag" for anything else, and needs no identity check.
- Chime is a payout app for USD. Its `$ChimeSign` can be typed with or without the `$`. An email, a link, a phone number with spaces or a name is refused as "Invalid characters".
- Every payout account refuses characters that do not show (zero-width, right-to-left) as "Invalid characters".

### Changed

- Changing the payout currency or the amount keeps the payout app and its review in place while the new estimate is read. Cents that change nothing (`25.00` for `25`) read nothing. If an app you picked does not take the new amount, Cash out asks for another; one it had picked itself is replaced.
- Cash out is one line: the USDC amount, the payout app as its logo, the payout and its currency. The minimum, the expiry (or what is missing) and `Max` are under it. On a phone the payout moves to a second line only when the first cannot hold it. The review no longer shows the rate, and its labels are read out instead of shown.
- The payout app picker shows logos over names, four across.
- What Cash out's first info button showed, the Peer escrow address included, is behind one info button beside `Max`, on every step and at every width. So is "Holding deposits to Peer and accepts the terms.", which a wide frame used to show above the hold.
- Cash out shows what an app pays before its account is registered. The figure stands until the amount, app or currency changes, and cannot be held. A fee reads "Peer fee 0.25 USDC", and the connect step is its button alone, without a title.
- A host's `fiatCurrency` of `EUR` or `GBP` now also sets the Cash out currency. It used to be ignored there, and Cash out opened in USD.
- The payout app picker no longer repeats the estimate under each app.
- Payout apps that do not pay the chosen currency are left out of the picker instead of showing as unavailable.
- Cash out sells at the market rate with no premium, the same on every app: USD at 1, EUR and GBP from the Chainlink feed Peer's contract reads. It used to copy the rate and the limits of another seller's deposit, which held Revolut to 1 USDC. One buyer can now take from 1 USDC up to the whole order.
- EUR and GBP cash-outs follow the market until a buyer starts, never more than 1% below the rate shown; the review shows that floor as "Minimum". A feed over 24 hours old, or more than 3% away from its reading a day earlier, is refused before signing.
- The Cash out review has a pencil beside the payout account, to use a different one. It is off while the hold confirms.
- When a EUR or GBP estimate changes after the hold, the order card states the new floor too: "Now ≈ 23 EUR. Minimum 22.77. Nothing sent."
- USD payout apps are named one by one: Revolut, Venmo, Cash App, Zelle, X Money, Wise and Chime. An app added by an update of `@zkp2p/sdk` no longer opens by itself, and one not named (PayPal) is left out of the picker.
- What a buyer leaves of a cash-out, 0.1 USDC or less included, stays the user's to withdraw. Peer used to keep it.

### Fixed

- Pressing "Hold to cash out" or "Hold to buy" while it was inactive, and lifting once it was active again, no longer confirms without the hold.
- A cash-out whose USDC was released by hand in Peer's app shows what is paid and offers the rest to withdraw. It stayed at "Deposit unconfirmed. Don't deposit again."
- A Cash out review closes when the balance falls below its amount, and comes back with the balance. The hold stayed active beside "Need 30 more".
- A second cash-out to the same app in one session goes through. It failed right after the hold with "Deposit unconfirmed. Don't deposit again.", though nothing was deposited.
- A price update that lands just before a EUR or GBP deposit asks for the new estimate. It ended the order.
- Cash out refuses a Revolut or X Money payee from Peer that is not the account typed, before anything is signed.
- "Try again" after a refused Cash out estimate reads the offers again. It repeated the old offer, which kept failing once the rate had moved.
- The next cash-out to the same app goes through after the wallet reconnects or switches and comes back. It failed with "Peer declined. Nothing sent." until a reload.
- A cash-out Peer refuses before any deposit says "Not deposited", never "Deposit unconfirmed".
- A ready payout app no longer leaves the Cash out picker while another app's setup is open. Its offer expires after 20 seconds; opening the picker then reads the offers again.
- Cash out no longer shows the connect step (`Open Peer app`, `Use a different account`) beside the review of an account registered in the same session while its estimate is read again.
- Changing the Cash out amount or app while an estimate is being read closes the old estimate. It could stay, and the hold then deposited the old amount while the line showed another.
- A cash-out whose last 0.1 USDC or less went to Peer no longer says the rest was returned; it says how much was paid. It is also saved as finished, so a reload does not reopen it.

### Removed

- `PeerConfiguration.currencyHash` (returned by `peerConfiguration()`), which was always USD's. Use `resolveFiatCurrencyBytes32(code)` from `@zkp2p/sdk`.

## [0.20.5] - 2026-12-26

### Fixed

- Buy with Peer matches a captured Revolut payment to the order's payee by its on-chain hash, as Peer's attestation proves it (other rails, whose history may list a name instead, compare as before): a Revolut `recipient.username` pays the order when its `keccak256`, byte for byte as listed, is the intent's payee. Before, it compared Peer's handle text, and a handle written differently from the app's own (a revolut.me link, `@`, case) read every payment as "Paid to another account".
- The handle Buy shows is the form that hashes to the order's on-chain payee, so the buyer pays the account Peer will check. A handle that does not hash to it is shown as Peer gave it, and logged.
- "Paid to another account" now names the account this order pays ("Paid to another account, not maker7."), which the "Pick your payment" step no longer showed.
- A captured history whose payments all predate the order (the new one still pending in the app, which Revolut lists without a completion date) now reads "No payment since this order. Pending in Revolut? Capture again once it's done." instead of "Paid to another account": a payment's date is checked before its currency and payee.
- "Pick your payment" has **Payment details**, back to the amount, the account and Capture while the order is open (shown only then), so the buyer is never stuck there; back there it reads "Paid already? Don't pay again. Capture it in Peer."

## [0.20.4] - 2026-12-25

### Fixed

- A Peer purchase finished or closed outside this page (in Peer's own app, or pruned) now settles on its own instead of sitting on its payment step. The payment step is read every 30 s like the later steps, and each read checks the intent on-chain. Once it is closed there, Peer's indexer says how:
  - A fulfillment is adopted only after its receipt holds this intent's fulfillment, and then passes the widget's own checks: bought, held or released.
  - A pruned order ends as "Cancelled or expired".
  - Closed but not yet labelled, it stays unconfirmed and cannot be dismissed for an hour (likely paid, maybe held); after that, Peer's record will not say (a manual release, a missing row) and Dismiss returns.
- Past its expiry and still open, an order with no capture ever opened ends as "Cancelled or expired". One the buyer may have paid stays "Payment unconfirmed" and is read on, since Peer can still fulfill it until it is pruned. Neither goes back to paying.
- In-page Buy keeps a purchase that failed after it was signaled on screen with its steps, rather than dropping back to a fresh quote and "Hold to buy".
- Dismiss is offered for an unconfirmed purchase past its expiry, even after a capture was opened (it only hides it here), unless the intent was seen closed on-chain within the last hour.
- Buy with Peer: a dismissed purchase that was submitted and hasn't finished has "Open purchase" in Activity again. It reopens in Buy and its status is checked, so one that was paid ends as bought. No new purchase can start until it is settled or dismissed again.

## [0.20.3] - 2026-12-25

### Added

- "Send" on each "Held privately" row in the claims list opens that payment in Transfer > Stealth funds, ready to send; Back returns to the claims list. A payment that can't be sent right now shows its status ("Sending", "Too small", "Try later.", "Try tomorrow") instead, and one in a token the widget doesn't know shows neither.

### Changed

- "Held privately" rows look like the Stealth funds list: token and network logos, the amount, and the one-time address on one line (tap for all of it) in place of "Payment details". "No stealth payments found" no longer shows above them.
- The Stealth Send screen's title is the logos and amount ("Send" is read, not shown), and "My wallet" is a quiet text button below Send.
- At double text size, claim rows wrap instead of squeezing the amount, and "Name or address", amounts' numbers, shortened addresses and network names stay whole.

### Removed

- The "How to move them" guide link under "Held privately" in the claims list.

### Fixed

- Buy with Peer: the chosen app and its quote stay past 30 seconds while you're at the page. The offers are read again before they lapse and the quote is replaced in place; after 3 minutes without a touch it shows "Offers expired", as before.
- "Report a bug" opened the moment a failure appears lists that failure with its support code, not an earlier one.

## [0.20.2] - 2026-12-25

### Fixed

- Buy's capture works from the payment step again (live 0.20.1 retest: "Peer not ready", then the owner had to finish on peer.xyz):
  - Peer's readiness is checked when the payment step opens, every 20 s and on coming back to the tab. Capture never says "Peer not ready" because the buyer spent over 30 s paying; a stale check is redone from the press ("Peer ready. Press Capture again.").
  - What the extension needs is named before the buyer pays, with its fix: "Peer extension not found. Install or enable it in your browser.", "Peer extension not connected. Connect it." (**Connect Peer extension**), "Peer extension out of date. Update it in your browser.", "Peer extension didn't answer. Open it once in your browser." (**Check again**). Checkout uses the same words.
  - While Peer is open: "Sign in to {app} in the tab Peer opened."
  - Embedded on a host, a Revolut payment is proved by its place in Revolut's whole list (`originalIndex`, carried by widget-lib's bridge), not among the visible rows; a card payment or top-up above it no longer makes Peer check a different transaction. A row without it (a host on widget-lib 0.18.1 or older) is never guessed: hosts need widget-lib 0.18.2.
  - The capture waits the extension's 15 minutes, not 2: signing in to Revolut's website often took longer. An extension error (another Peer request open, the tab closed, the host refused) ends it at once with "Peer couldn't read Revolut." and **Capture again**, and so does any result that proves nothing (PeerAuth answers a capture once); identity enrollment ends the same way on an error. On an older host the step says "This page can't verify Revolut payments yet.", never "no payment found".

- Buy with Peer: Check status settles purchases from smart-account wallets (ERC-4337, or any relayer) after a reload. The purchase is matched by the orchestrator's event (owner, deposit, amount), not by the transaction's sender and target.
- Two identical Peer buys within two minutes are told apart by signal time; if that can't tell, the purchase stays unconfirmed.

### Changed

- Buy's payment step on a phone: the amount and the payee on one row; the warning in one line ("USD only. No card. Late: no refund.", "No card" where the rail has a payment link); one row of tools under it: "Open in Revolut", a QR code button and the rules' (i); both panels open upward from that row, never over their buttons, Capture or past the frame; terser rule wording (no rule dropped; "No currency conversion: Peer deducts 3%."). The phone-fit check holds an open panel inside the frame and above Capture.

## [0.20.1] - 2026-12-24

### Changed

- Transfer, its Stealth send quote, Receive, Claim and Activity fit the /trade page on phones too (360 x 640 and 375 x 667, the host's analytics bar up), as Ramp and Swap do since 0.19.21. Same look, phones only (a frame up to 400 px, `styles/candidate-d/phone.css`), heights at a 344 px frame:
  - Transfer 554 -> 528 px: the Stealth help's (i) moves to the To line; its words are read.
  - Send quote 788 -> 529 px: "Back" sits on the recipient card's line; the card reads "Stealth · Base to Ethereum" with what Stealth hides behind its (i) (every width in Candidate D); the From / To labels are read, not shown, and the wallet chip leaves the quote, whose amounts are locked (the tab row's account chip and Swap keep it; "Show all" stays for a cut-off amount); the receipt drops the "… receives" line the card and the To amount already say.
  - Receive 661 -> 503 px: the address first, its QR code behind a QR button beside Copy.
  - Claim with many payments 1359 -> 524 px: the title on one line, "Send to" and its two choices on one row, and the payments in a list that scrolls inside the card past 150 px, as Activity's does (a keyboard-focusable "Claimable payments" region).
  - Activity: its list caps at 220 px.
- `phoneFit.browser.test.tsx` holds every recorded state to the host's budget at both phones (542 and 569 px).

## [0.20.0] - 2026-12-24

Pins `@xochi/client` 0.15.0 and `@xochi/signer` 0.18.0 (publish both first). Held Stealth payments move through Riddler's held-move API, gated on the `/capabilities` flags `heldMove`, `heldMoveAnnouncement` and `claimAnnouncement`; Base Sepolia (84532) is covered for the staging rehearsal.

### Changed

- Transfer > Stealth funds is one list of Stealth payments, held or not, and one Send screen for whole payments. A held payment moves through Riddler's held-move API (`/api/stealth/claim/held/{prepare,submit}`): the fee comes out of the payment or Riddler sponsors it, and the app rebuilds and checks the served operation (calls, amounts, pinned paymaster, EntryPoint and 7702 delegate, op hash) before signing. A recipient with Stealth gets a new one-time address each time, derived in the app and checked again before signing. Your own wallet and an address paid before take Hold to send, with a confirm step for keyboard and screen readers. A sent payment is remembered on the device (salted, no addresses), so it says Sending after a reload and cannot be sent twice, until the chain settles it: past the op's `validUntil` when it has one, or once the held address's EntryPoint nonce or balance moves (a null `validUntil` never settles by time). Submit answers go by HTTP status: a 422 (or the multi-claim 400) was never broadcast and shows Not sent; a 503 resubmits the same op after `retryAfter`; a 410 or anything else keeps Sending. A held row worth less than a move costs, or left with a self-pay move's unused fee, says Too small. Held moves, and their one-time address, wait for Riddler's `heldMove` and `heldMoveAnnouncement` capability flags (off until set).
- A claimable Stealth payment sent to a recipient with Stealth also goes to a new one-time address once Riddler's `claimAnnouncement` flag is on: `/api/stealth/claim/prepare` gets the app's R and view tag (`announcement`), and the served `executeBatch([payout, announce])` is rebuilt and checked by `@xochi/signer`'s `verifyAnnouncedClaimUserOp` / `verifyAnnouncedEip7702ClaimUserOp` before signing. A 503 `announcement_unchecked` reads "Try later.". `carriesRecipientCredit` is read only on a prepare that sent an announcement. A one-time address is not remembered as a wallet paid before.
- A recipient with Stealth is never paid at their normal, public address. When no new one-time address can be used (`claimAnnouncement` or `heldMoveAnnouncement` off, or Riddler refusing the announcement with `chain_unsupported`, `recipient_cannot_move_token` or `announcement_invalid`), the screen says "Can't pay this address." and Send stays disabled, for held moves and claimable payments alike. Recipients without Stealth are unchanged.
- Stealth send screens, from the design critique: the hold's confirm button is outlined and ignores presses for its first 0.5 s, so a double tap can't skip the hold. Network and token logos on every row and in the Send, Sending and Sent titles. Each new screen moves focus to its heading (My wallet to the address field). A progress bar, named for screen readers, shows while a recipient is looked up, and during unlock. Try again on Not sent keeps the recipient; a refusal that may pass turns Send into Try again, and offline says "Offline.". A daily-limit refusal shows "Try tomorrow" on the list until 00:00 UTC; "Fees are high" no longer marks the row Too small. Rows wrap at double text size, and addresses shorten to 6 + 4 characters when space is tight. Arrives is hidden when the fee is Free. "My wallet" clears whole on the first edit. Amounts show at most 6 significant digits, rounded down, with every digit on tap. Sent names your own wallet "My wallet" and shows a typed address as a tappable short address. Row Send buttons use the main button style.
- Stealth send screens, second critique: addresses keep 10 + 8 characters on a phone at normal text (6 + 4 only at large text). "Fees are high. Try later." offers Try again, and Try again keeps keyboard focus in the address field. A held Enter no longer passes the confirm step. The network badge on the token logo is larger. Row Send sits on the right when a row wraps, and "Invite a friend" fits at large text. Typing before "My wallet" keeps what was typed. Sent shows a pasted Stealth address as a tappable short address. A recipient whose Stealth registration exists but can't be read gets "Can't pay this address." (`resolveRecipient` marks it `stealthUnreadable`), never their public address; a lookup that fails outright reads "Try later.", or "Offline." when the device is offline.
- Words: "Still here, minus X." replaces "Your payment is still here. Fee taken: X" when a fee was charged; "Can't pay this address." for an address that can't be paid, "Can't be sent." only for a token or network that can't; "Try later." on rows while sending is switched off on the server; "Try tomorrow."; "Publicly links wallet." and "Links to last payment.". The list's "Stealth" title is for screen readers only, and "Separate from your wallet." is gone.
- Held-move refusals are read in the Xochi API's shape (`{error, error_category, retryAfter}`, xochi PR 1098) as well as Riddler's (`error.code`, `details.reason`) and the earlier draft's; the most specific known code wins, and `retryAfter` is read at the top level too. New codes: `account_unsupported` and `validation_failed` read "Can't be sent."; a pending submit without `txHash` or `feeCharged` parses.
- Held submit answers follow Riddler 6c33671c2, and "Not sent" needs proof. A 503 or a 429 waits `retryAfter` and submits the same op again. Only a 503 `temporarily_unavailable` proves nothing went out; a plain 503 (load shedding), `claim_service_unavailable`, a 429 or a 200 `pending` does not. A send ends as not sent on a 422 or a 500 `internal_error`, or on a 400, 401, 403, 410 or running out of polls when every earlier answer was a 503 `temporarily_unavailable`. Otherwise it stays Sending and settles by the nonce or balance.
- A held submit answered 500 `internal_error` (Riddler #1665: it comes only before any send attempt) ends as not sent at once, without polling; any other 500 still keeps the send pending. On a quote it reads "Try later.". Held submit now sends the `chainId` prepare served, so the Xochi API picks that chain's Riddler.
- A held quote refused `sponsorship_unavailable` (Riddler's 422: this chain does not sponsor, so a token Pimlico takes no fee in cannot move) reads "Can't be sent." with Send disabled, not "Try later.".
- Claim all stops at Xochi's daily free-claim limit (3 sponsored claims a user a UTC day; 429 `free_claims_exhausted` on claim prepare or submit) instead of preparing every remaining row only to be refused: the batch ends at the first such answer, says "Try tomorrow.", and leaves the remaining rows claimable. Nothing retries it; an in-flight claim's poll that meets it ends as unconfirmed. A single claim, review or not, says "Try tomorrow." too. Sweeps and held moves are not counted.

## [0.19.21] - 2026-12-24

### Changed

- Candidate D on phones (a frame up to 400 px wide) is denser, so every Ramp and Swap state fits the /trade page at 360 x 640 and 375 x 667 with the host's analytics bar up (tallest state 542 px at a 344 px frame with the host's Trust row, from 715 px). Same look, set in `styles/candidate-d/phone.css`: 8 px card padding and gaps, 2 px segmented wells, tighter From / To wells and quote rows.
  - Swap: the mode caption ("Recipient and amount visible") is read, not shown (the segments and their (i) say it), so the host's Trust row has its line to itself; the flip sits on a 4 px seam between From and To; the balance shows its coin and amount without the word; "Payment: Gasless" is dropped when there is nothing to approve.
  - Buy: while a purchase is under way the locked amount field and its (i) give way to the flow line; the amount and rate sit on one line; how to pay, the no-refund warning, the app link and the rules are one block ("From your Wise account, in USD only. Late or unverifiable: no refund.").
  - Buy and Cash out: the (i) with the terms sits beside the hold button and opens upward with what holding accepts on top; on screen stays where the USDC goes ("To 0x1234…5678", Buy). Cash out's quote drops "App" (the picker names it) and reads "Rate 1:0.99 Valid until 12:00 PM".
  - The move after a Buy: Keep USDC sits beside Get quote. Cash out funding tiles and the setup heading are tighter.
- At every width and in both looks (classic too): what Public or Stealth shows after a Buy is behind an (i) beside the choice; Buy's payment step reads as one block ("From your Wise account, in USD only. Late or unverifiable: no refund."), with the app link and the Payment rules (i). On a phone, Buy's disclosures (i) moves to the flow line while the purchase is under way.

## [0.19.20] - 2026-12-23

### Added

- When Buy's capture finds no payment that matches the order, it says why in words ("Paid in SGD, not USD.", "Paid to another account.", "No 3.10 USD payment found in Revolut.") and lists up to five payments sent since the order. Tapping yours confirms it in the wallet, and Peer checks it (a wrong currency costs 3%). "Capture again" reopens Peer, and "Email Peer support" opens a mail to support@peer.xyz with the order link and the issue filled in. A capture that stays unconfirmed shows the same reason and link. If Peer does not accept the payment, nothing was sent and the order stays open to capture again; a declined wallet prompt leaves "Confirm payment".

### Changed

- Buy's quote shows what you send, rounded up to whole cents ("You pay 26.00 USD"). The exact quote is under its (i).
- One name for a purchase whose outcome is unknown: "Payment unconfirmed. Don't pay again." (it was also "Status unknown" and "Unknown. Check before sending again").
- The cancel confirmation says "Only if you haven't paid, in any currency." A wrong-currency payment is still a payment.
- Buy and Cash out terms open from an (i) beside "Holding accepts…" instead of a "Terms" link that grew the review in place. Cash out's hold line drops "Own account only." (its account field already says so), and Buy's steps line reads "Approve, pay in your app, capture, confirm."

### Fixed

- A buyer's "Cancel order" is no longer reported to the host as a failure: `ramp:terminal` carries `outcome: "cancelled"`, no `diag:failure` is sent, and Activity shows "Cancelled" (pins `@xochi/widget-lib` 0.18.1).

## [0.19.19] - 2026-12-23

Pins `@xochi/client` 0.14.3: Robinhood Chain (4663) joins the trusted stealth chains, so scan and claim cover payouts there.

### Added

- Buy, the move after it and Cash out share one line of money (app logo, amount, token with its network) and one segmented progress bar. Cash out turns amber after 30 minutes without a buyer.
- Buy reads a waiting order's status every 30 seconds while the page is visible. That read never opens the wallet, never takes focus from another field, and never turns a known state into "Payment unconfirmed".
- Cash out funding shows each token you can swap from as a logo tile, and "Recheck balance" is an icon.
- Report a bug opens a small panel beside its control: recent failures with their time, Feedback, and Other with a text field. Click 1 opens it, click 2 sends. It says "Sent" or "Not sent", and ignores a second tap while sending. A refused note reads "Not sent", and the link comes back for a second report.
- An order report carries a `submission_id`, the same one on a retry.
- The payment-app list says why an app is not available, once per reason, above its logos.

### Changed

- Robinhood Chain (4663) reads fall back to PublicNode when the chain's own RPC fails. Stealth scans cover 4663 once `@xochi/client` trusts its factory (Riddler item 368), and a chain whose reads fail leaves the whole scan incomplete.
- Shorter text across the widget.
- Addresses and hashes take one line, shortened in the middle with "…". Where you check one before sending, it shows 10 characters, then 8. Tap it for the full value; Copy and QR codes always use the full value.
- "Move" replaces "Route" after a Buy. The card is rebuilt for every state, with one main action.
- Activity rows are one line. "Unconfirmed" marks an order whose funds may have moved; "Try again" shows only on one that never executed.
- Confirm, Deposit, Transfer review and sent, Receive, and the failed swap dialog have new layouts. The deposit warning is 12 px and readable in the Light theme, and its buttons are 44 px.
- A partly paid Cash out says its sums on one line: "10 of 25 paid · 10 to withdraw".
- Public and Stealth show an icon and the word everywhere.

### Fixed

- Buy's "Open in Revolut" link and its QR code now fill in the amount and the quote's currency (`revolut.me/<handle>?amount=310&currency=USD`, the parameters Revolut's own QR codes use). Without them Revolut opened in the payee's own currency (Singapore dollars on a live USD purchase), and the buyer typed the USD amount in SGD. Any quote currency is filled in, with its minor unit from `Intl` (2 for USD, SGD and CAD, 0 for JPY).
- Buy asks for an amount a payment app can send: the quote rounded up to whole cents ("Pay exactly 3.10 USD" for a 3.09119 USD quote, not the six provider decimals). The payment step shows it in large text beside the payee, with a copy button, over "Your Revolut account. Pay in USD, not your local currency."
- Capturing a Revolut payment in Peer can succeed. The capture expected a positive decimal amount, but Revolut lists a sent payment as negative minor units ("-310"), so every Revolut capture ended in "Payment unconfirmed". It now reads that form, accepts the rounded-up amount, compares Revolut and X Money handles without `@` and case, keeps only completed Revolut rows, and adds the history `index` Revolut proofs carry, as Peer's app does.
- A capture that finds no matching payment logs why, in codes and counts only (no amount, payee, date or params): `[xochi-widget] Peer capture: no matching payment {"rail":"revolut","reason":"no_row","rows":20,"matched":0,"reasons":{"currency":1,…},"currencies":["SGD"],"expected":"USD"}`, and `Peer capture ended without a payment proof {"rail":…,"reason":…}` when the capture window closes.
- A move to a Stealth address keeps Stealth after a failed quote or a reload. The mode is saved with the purchase before the first quote. Another person's address is not saved; the card asks for it again.
- A cancelled or finished Buy no longer shows its old quote above the result.
- Cash out names the withdrawal step instead of "Finding a buyer" while it waits for the wallet.

### Removed

- A failed swap no longer sends a report on its own.
- The suggestions to switch to Public after Stealth or Canton was chosen.

## [0.19.18] - 2026-12-23

### Fixed

- Buy no longer refuses Peer's signature with "Quote changed" when the fees Peer signed leave the buyer more USDC than the reviewed quote. The check required the USDC left after the signed fees to equal the quote exactly. Now it refuses only when the buyer would receive less. More (a smaller signed fee, or a split that rounds up) is accepted, and the payout check after fulfillment accepts at least the reviewed USDC. An empty signed list where the quote charged a fee is still refused before the wallet opens, and a held payout must equal the fulfilled amount.
- Both outcomes log the compared numbers, amounts and fee fractions only, never an address: `[xochi-widget] Peer signed intent refused {"reason":"delivered","amount":…,"receive":…,"delivered":…,"fees":[…]}`, or `Peer signed fees leave more than quoted {…}`.

## [0.19.17] - 2026-12-23

### Fixed

- A resumed Buy no longer stays "Status unknown" and blocks every new purchase when its intent is gone.
  - **Finding the intent:** with no local resume checkpoint, "Check status" finds the intent from the purchase's own Base transaction (the summary's `signal_tx`).
  - **Reading the outcome:** it calls the intent over only when the orchestrator no longer holds it AND Peer's indexer says how. A cancelled or expired intent reads "Closed (cancelled or expired). Paid already? Contact Peer support.", stays on screen and no longer holds Buy back. A fulfilled one reconciles as before.
  - **Otherwise unknown:** a lagging or failing indexer, a network error, or a manual release stays unknown.
  - **Never reopened:** a checkpoint that was read and rejected is never reopened for payment.
- A resumed purchase whose status stays unknown, with nothing in flight, or that cannot load, offers "Dismiss" ("Hides it here only. Paid? Ask Peer support."). It frees Buy and changes nothing on-chain or at Peer. Activity then reads "Dismissed here, outcome unknown". Another wallet's purchase is never dismissed.
- A resumed purchase whose intent is still open offers "Cancel order". Its two-step confirm warns that a payment already sent is lost.

## [0.19.16] - 2026-12-23

Pins `@xochi/client` 0.14.2: Polygon (137) joins the trusted stealth chains, so scan and claim cover payouts there.

0.19.15 was tagged (`widget-v0.19.15`) but never published. The release gate refused it because `@xochi/client` source had moved past 0.14.1. 0.19.16 carries everything listed under 0.19.15, with client 0.14.2.

## [0.19.15] - 2026-12-23 (not published)

### Added

- Buy's payment step names Peer's payment rules in one line ("Your own Revolut account, one payment, USD only."), with the full list behind its info button.
  - The shared rules: an individual account you control, exactly the amount in one payment and the rail's currency, any fees on the buyer, and no refund if late.
  - Each rail adds its own. Revolut: pay from the balance in the app, no card on the link, no currency conversion (penalized 3%), and no Business, Kids & Teens or joint accounts.
  - The pay-by line keeps "or no refund" visible. Paying is the consent: there is no checkbox.
- Revolut payments get an "Open in Revolut" link (`revolut.me/{handle}`) and its QR code, for paying from a phone.
- "Cancel order" cancels an unpaid purchase from the widget: a second "Yes, cancel" press ("Only if you haven't paid"), then one wallet transaction (`cancelIntent` on Base). The purchase then reads "Order cancelled. Don't pay." and stays closed.
  - It is never offered once the buyer may have paid: after a capture was opened in Peer (even a failed one), on a purchase resumed after a reload, or after capture.
  - From the wallet prompt on, the page hides the payment instructions ("Cancelling"), and a marker in browser storage (keyed by a digest, not the intent hash) withholds the payee from any later page, a reload included. Only the buyer's own refusal in the wallet undoes it.
  - A cancel that may have been sent but was not confirmed leaves the purchase in doubt ("Cancel sent. Don't pay. Check status."), never payable again.
  - An armed "Yes, cancel" is disarmed when the buyer returns to the page.
- A purchase the buyer closed ("Didn't pay. Close" or a cancel) is now final: a later status read no longer revives it.

## [0.19.14] - 2026-12-22

### Fixed

- Buy shows who to pay after the intent confirms. The payee read went to Peer's `GET /v2/makers/{rail}/{payeeHash}`, a route that needs a Peer API key and answers a wallet-signed request with `401 maker_details_require_authentication`. So the first live purchase stopped at "Status unknown" with no payee, and "Check status" failed the same way. It now uses Peer's documented owner route, `GET /v2/makers/intent/{intentHash}`, with the same single wallet signature. The handle is refused if Peer's answer names another payee hash or rail than the intent recorded. The answer's shape is undocumented, so a refusal logs `[xochi-widget] Peer intent payee refused` with the reason and the answer's key names, never values. The resumed-purchase reveal uses the same route.
- Base reads fall back to `base.drpc.org` after PublicNode and `mainnet.base.org`. PublicNode answered a live purchase with 403.

## [0.19.13] - 2026-12-22

### Fixed

- Buy no longer refuses Peer's `/v3/sign` signature with "Quote changed. Nothing sent. Get a new quote." because the response has no payee handle. Peer reveals a payee only to the intent's owner once the intent exists, so `/v3/sign` carries no `offchainId`, and the check that required it refused every live signature (`signature_fields`). The signature fields are now checked at least as strictly as Peer's SDK does: a non-empty, even-length hex `signedIntent`; a positive decimal `signatureExpiration` (a string, or a safe JSON number); and an even-length hex `payerCommitment` (`0x` when none).
- The refusal log is one plain string, readable without expanding it: `[xochi-widget] Peer signed intent refused {"reason":"signature_fields","field":"payerCommitment"}`. The field appears only for `signature_fields`, and no value is ever logged.

### Changed

- A fresh purchase now asks for one more wallet signature, right after its transaction confirms and with no extra click: Peer's owner-only read of who to pay ("Sign to see who to pay (3 of 3)"; the earlier prompts now read "1 of 3" and "2 of 3"). A browser widget cannot avoid it without a server holding a Peer API key with maker-read permission.
  - Before reading, the widget checks the intent's on-chain payee against the quote's. A different payee shows nothing, and the purchase stays "Status unknown. Don't pay again." If the intent read fails, **Check status** re-reads it first.
  - Peer spends each signature once, so the widget waits (with no signature) until Peer's indexer lists the intent, then signs once.
  - If the read is refused, or the prompt goes unanswered for 90 seconds, the purchase stays signaled and in doubt. **Check status** joins the open prompt or shows its answer, with no second prompt; a refused read, or a prompt left unanswered for 3 minutes, needs one new signature on that click. It never signals a second intent. A purchase whose payee is still pending ends as expired once its intent expires.
  - Failures log as plain strings with Peer's status and error code only: `[xochi-widget] Peer payee read failed`, `Peer intent read failed`, `Peer indexer read failed`, `Peer intent payee differs from the quote`.

## [0.19.12] - 2026-12-22

Pins `@xochi/client` 0.14.1.

### Changed

- One tap for "Switch to …": in Swap and Shielded or Stealth Send, the tap that switches the wallet to the origin chain carries on into the review once the wallet reports that chain, on the quote already held (no second quote). Public Send's review does the same and goes on to the wallet approval. The switch still runs only from that tap; a declined or failed switch keeps today's message and does nothing else. Any form edit after the tap, or a wallet that reports the chain more than 30 seconds later, drops the tap, so a switch made by hand later never opens the review on its own. Needs the `@xochi/client` change that keeps a held quote across a chain switch.
- A bare word (no `@`, dot or prefix) is read by the destination it is typed for. Swap's Shielded zk.money field and the Shielded recipient sheet read it as a zk.money tag (`memory-rocky` as well as `@memory-rocky`), and both fields' placeholder now reads "zk.money tag" (was "@tag"). Transfer and Swap's Public and Stealth recipients assume no naming system, so a bare word stays invalid there, as before; ENS names, `.gwei`, `.wei`, 0x addresses and zk.money's own forms (`@tag`, `tag.zk.money`, a zk.money link) work wherever they did. 40 or more hex characters without `0x` (an address pasted without its prefix) is never read as a tag. `resolveRecipient` and `useSendRecipient` take the reading as `bareWord` (`"zkmoney"`, or `"ens"` for `<word>.eth`, which no destination uses yet).

## [0.19.11] - 2026-12-22

### Fixed

- Buy no longer refuses an intact Peer `/v3/sign` signature with "Quote changed. Nothing sent. Get a new quote." over how the response is spelled: the check required the response's top-level `referralFees` to equal the signed `intentData.referralFees` byte for byte (the top-level list is not what Peer signs and may differ), and the signed amount, rate and deposit id to be strings spelled as the quote's (a JSON number deposit id was refused). Checkout now carries the signed `intentData` fees (the top-level list only when `intentData` has none, as Peer's SDK does), compares signed integers as numbers (a JSON number only while it is a safe integer), and still refuses any fee or term that would leave the buyer other than the reviewed USDC. Each refusal now logs which check failed (`[xochi-widget] Peer signed intent refused`, `{ reason }`), with no values.
- Cash out registers the account as Peer hashes it. Revolut and X Money handles go without a leading `@` and lowercased, and PayPal emails lowercased. Peer answered a Revolut `@name` with "Revolut profile not found", which the widget showed as "Account rejected by Peer", and an X Money `@Name` registered a hash its connect step never matched. The masked account shown afterwards is the one registered, and a lone `@` reads "Enter your account". A refused account now reads "Peer did not accept that account. Check it and try again."

## [0.19.10] - 2026-12-21

Pins `@xochi/client` 0.14.0, `@xochi/signer` 0.17.0 and `@xochi/widget-lib` 0.18.0 (item 533).

### Changed

- Stealth claims (item 533). Once this session has scanned, "N claimable" (Claims tab, Activity, assets strip, claims nudge) counts the scan's claimable rows, not the server's settlement rows. A row the service refused for good (no record, or a permanent refusal such as `claim_unsupported`) is kept as such for the session: it says why ("Payment record missing." or "Can't be claimed here.") with the standalone claim guide, is not counted, and claim all skips it. An already-claimed row with a balance left moves under a collapsed "Leftovers" group ("Already claimed · 0.01 USDC left · Base"). A row whose balance could not be read offers "Retry scan" instead of Claim and is not counted. A failed claim's reason shows as text under its row instead of a "!" tooltip; `claim_not_indexed` and `claim_reverted` offer "Retry scan". Owner-approved strings: `CLAIM_COPY.leftovers`, `cantClaim`, `recordMissing`, `notIndexed`, `reverted`.
- The plain Claim button runs the review's checks before prepare: it refuses a payment that shares its account with another scanned payment, and one whose live balance no longer covers the announced amount, so no sponsorship is spent on an op that would be refused or revert.
- Full-balance claims (item 533, Riddler item 535). When the live balance this widget reads covers the announced amount, a claim (Claim, Claim all, and the reviewed Send) asks for `fullBalance: true`, so anything else that reached the account leaves with the payment. The op is signed only if it pays exactly that balance and the served `payoutAmount` agrees (`verifyFullBalanceClaimUserOp` / `verifyFullBalanceEip7702ClaimUserOp`); otherwise the exact announced amount, as before. A full-balance payout above the announced amount is no longer flagged "amount differs". Native ETH payouts read the balance with `eth_getBalance`.
- Sweep leftovers (item 533). Each Leftovers row gets "Sweep leftovers": it signs the v2 sweep proof with the payment's stealth key, prepares `action: "sweep"`, checks every served entry against balances read here (`verifySweepUserOp`), then signs and submits. It pays the destination a claim would (the private address by default, or the wallet). A sweep the service will not do shows one line instead of the button: "Too little to sweep.", "Nothing to sweep." or "Can't be claimed here.". The new categories show short lines under the row (`claim_payout_balance_short` reuses "The live balance cannot cover the verified payout." with "Retry scan"). A failed sweep never shows a server's or an exception's text: a verifier refusal reads "Unable to verify the Stealth funds transfer.", and anything unmapped reads "Something went wrong. Try again.". Owner-approved strings: `CLAIM_COPY.sweepLeftovers`, `swept`, `tooLittleToSweep`, `nothingToSweep`.
- A failed live-balance read on the plain Claim path says "Balance unavailable" with "Retry scan" (was "The live balance cannot cover the verified payout."). Claim all stops at `claim_unavailable`, as it does at a rate limit.
- The reviewed Send refuses before prepare when the balance it reads cannot cover the payment ("The live balance cannot cover the verified payout."), as the plain Claim does, so no sponsorship is spent on a prepare it would refuse.

### Fixed

- The Shielded To amount shows 0 before a quote, as Public and Stealth do, instead of a dash. A loaded quote that omits its payout still shows "—".

## [0.19.9] - 2026-12-21

The first published release since 0.19.6. 0.19.7 and 0.19.8 were tagged (`widget-v0.19.7`, `widget-v0.19.8`) but never published: release.yml's prerequisites guard refused both while the pinned `@xochi/sdk` 0.11.0 lagged `packages/sdk/src`. 0.19.9 ships their entries below plus this pin.

### Changed

- Pins `@xochi/sdk` 0.11.1 (was 0.11.0), whose `decodeContractError` names ERC-8262's `VerifierAddressRevoked`. No widget code changes.

## [0.19.8] - 2026-12-20 [SKIPPED]

Tagged, never published; shipped in 0.19.9.

### Changed

- Buy no longer shows "Check again" once an app is chosen (its quote renews on its own, and "Try again" after a failed quote reads the offers again); it comes back when no app can be chosen. The hold's line says where the USDC goes ("Holding accepts the quote and terms. To 0x1234…5678."), the full wallet is behind the quote's (i), now named "Quote details", the steps line is shorter ("Approve in wallet, pay from your own app, capture in Peer, confirm in wallet."), and the rate leaves a purchase under way. Buy's quote now fits a 390 x 844 phone on staging.xochi.fi/trade even while the host's first-visit consent sheet keeps 147 px, where the page had scrolled 67 px.
- Cash out's review shows the rate beside the app, so each amount keeps one line, and its hold says "Holding deposits to Peer escrow, confirms your own account and accepts the terms." (the escrow address stays behind (i)). Every Ramp state checked fits the 1280 x 800 desktop frame (800 x 692) as measured on staging.

## [0.19.7] - 2026-12-20 [SKIPPED]

Tagged, never published; shipped in 0.19.9.

### Fixed

- Candidate D's recipient sub-page (Public, Stealth and Shielded) draws one focus outline, as the token picker's search does: the field's outline alone, no second ring on the input inside it. When the zk.money QR scan button has focus, its own ring shows and the field's outline does not; under forced colours that button takes a Highlight outline.
- Transfer's To and Amount fields, in both looks, draw no inner box inside their border and one focus outline: the field's outline alone, with no second ring on the input inside it. The Canton public receipt's fields, which share that markup, do the same.

## [0.19.6] - 2026-12-20

### Changed

- Ramp confirms with one press and hold. "Hold to buy" and "Hold to cash out" (hold the pointer, Space or Enter for a second; letting go early cancels) replace the consent and "this account is mine" checkboxes, the "Use this account" step and the Confirm click. The terms stay one "Terms" toggle away and, with what holding accepts, are read with the button; a screen reader's activation confirms directly. The amount and app cannot change while a hold is confirming. The fill follows the hold, or under reduced motion the label says "Keep holding…".
- Ramp quotes on its own. Entering an amount preselects the app used last (else the best estimate) and fetches the Buy quote or the Cash out estimate with no "Get quote" or "Get estimate" button. A lapsed quote or estimate is replaced in place (the review and what is typed in it stay) while the page is visible and was used in the last few minutes; otherwise, or after an immediate second lapse, one "Try again" or "New estimate" asks first. A failed quote or estimate offers one "Try again". The Cash out review sits under the amount and app, so changing either re-estimates instead of opening a separate step. A preselected app is kept once its review shows: a refresh never moves it.
- Cash out's wallet steps follow the hold: the USDC approval, then the deposit, prompt one after the other with no "Approve in wallet" click (a declined prompt waits for one). They stay two prompts: the deposit's preparation checks the approval on-chain first, so the two cannot be sent as one batch.
- Buy confirms the captured payment on Base by itself after "Capture payment in Peer", with no "Confirm payment" click (the review's steps still name that wallet prompt). Only a capture Peer accepted in this view does; a resumed purchase never prompts unasked.
- Ramp fits its frame at 390 x 844 and 1280 x 800 (a browser check holds seven states: Buy's quote, checkout and payment step; Cash out's review, setup, Seller Autopilot step and open order): the escrow address moved into the review's (i), the account form shows its format as a placeholder, an order's totals are one line each (zero rows hidden), its progress is one wrapped line, withdrawing unmatched USDC is folded until asked for, and a started purchase drops the quote's detail row.

## [0.19.5] - 2026-12-20

Pins the `@xochi/client` 0.13.1 release (item 546). No other widget change since 0.19.4.

### Changed

- Pins `@xochi/client` 0.13.1 (was 0.13.0), whose `TRUSTED_LONG_TAIL_SELLERS` trusts Riddler production's Arbitrum AtomicSeller, so a firm Arbitrum long-tail quote from `https://riddler.axol.io` with that seller can pass the client's checks. Every other deployment and chain still trusts no seller.

## [0.19.4] - 2026-12-20

### Added

- Ramp receipts: Buy shows the intent's Base transaction ("Purchase transaction", a Basescan link) as soon as the wallet returns it, and keeps it after a reload. Only that public transaction hash is stored; it is on-chain already and leads to the intent, which the widget itself never stores. Cash out shows the approval and deposit transactions as soon as they are sent, not only after the payout.

### Changed

- Shielded's To card names the destination first (item 545): zk.money with its mark, then its tag field, then the token alone (DAI, no network badge or line). zk.money is no longer a network in the To picker; the Shielded segment is the one way to it.
- zk.money's arrival note reads "zk.money charges about $0.40 on arrival" (was $0.35), matching zk.money's docs.
- The quote card and the review state zk.money's public leg as "Entry visible on Ethereum." (was "Deposit is public on Ethereum."). Activity and Send keep their wording.
- The mode icons Candidate D uses (eye, mask, shield) replace the three privacy bars everywhere a mode is marked: classic's Public, Stealth and Shielded segment, the Swap payee note, Send, Activity, the account overview and the configurator's What users see (the current mode inked, the others ghosted). The mode captions and names are unchanged; `PrivacyBars` is removed.
- The Shielded mode caption under the segment is its one sentence, "Amounts and participants hidden inside zk.money."; "Deposit is public on Ethereum." is no longer under it.
- The zk.money tag field: placeholder "@tag" (was "@tag or zk.money/@tag"); the hint "Use @tag or a profile link like zk.money/@tag." is removed; the label "zk.money @tag or link" is for assistive tech only; "Create account" sits on the zk.money row.

### Fixed

- Cash out setup no longer ends at "Finish setup in the Peer app, then check again." Venmo, Cash App and X Money need Peer's Seller Autopilot after registration: the widget reads Peer's public status for the registered account, offers one primary action ("Connect Venmo" / "Connect X Money", which opens Peer's connect page, or "Open Peer app" for Cash App) and rechecks on its own when the connect page closes or whenever the user returns to the tab. "Use a different account" replaces a mistyped account. Once the rail is ready the estimate follows without another click. An unreadable Peer status leaves the app temporarily unavailable rather than asking for setup again. The setup form has no "This … account is mine" checkbox (its copy says "Your own account"), one line of explanation, and no second "Check again" button. An unreachable Peer reads "Peer unreachable. Nothing registered. Try again." rather than "Account rejected by Peer".
- PayPal, Wise and Alipay cash-outs need a Peer identity attestation the widget cannot produce; they now read as unavailable instead of offering a setup that could never finish.
- Buy names each checkout step under Confirm: "Sign the Peer request in your wallet (1 of 2)", "Confirm the purchase in your wallet (2 of 2)", "Confirming on Base…". A declined signature or transaction reads "You declined in your wallet. Nothing was sent." (a declined transaction was shown as "Status unknown" and blocked Buy); an unanswered Peer reads "Peer didn’t answer. Nothing sent. Try again."; Peer's refusal code is logged. A checkout that did not start shows one action, "Try again" (a new quote), instead of a Confirm that repeated the refusal silently.
- After "Verify in Peer", Buy stays on the purchase with a fresh quote for the same amount and app ("Verified with Peer. Confirm to buy."). It had returned to an empty app picker with no message.
- Under Shielded no picker leaves the mode. Choosing a network or token from the To picker had cleared zk.money and dropped classic to Public (Candidate D to Stealth); the receive leg is now fixed and only the settlement segment leaves Shielded.

||||||| parent of 1de11af1 (widget: one focus outline on CD recipient field)

## [0.19.3] - 2026-12-20

### Fixed

- Candidate D shows each settlement mode's caption under the segments again, as in 0.18.9: "Recipient and amount visible", "Recipient hidden, amount visible", and the Shielded line. 0.19.2 had cut the Public and Stealth captions.
- Candidate D's caption line: the caption fills the line and the Trust row (Prove) sits at the card's right edge, where it had floated mid-card. The Trust column takes its content's width, so on the 440 px card Public and Stealth hold one line beside "Trust: Prove"; with no Trust row the caption has the whole line. A caption that does not fit breaks into even lines between words. Under a 300 px line the caption goes under the Trust row. Inside this line the signers' marks stay hidden and the testnet tag stays tight at every size, as they did before. On a phone-width line (300 to 336 px), the rate and testnet tag give way.

## [0.19.2] - 2026-12-20

### Changed

- The confirm sheet says what the user does: "You pay 50 USDC" and "You get 49.89 USDC" ("You get at least …" for a minimum payout), each over its network as a logo line ("Base"; "Ethereum · Stealth"). The pull quote's two signatures are counted on the Payment row ("No gas · sign twice") instead of a footer note.
- Shorter copy (item 527). Removed: "Sends screen name, layout and size." and "Sends screen details and support code." under Report a bug; the confirm footer's "Paid as quoted, or a full refund." / "Minimum payout or a full refund." and "You'll sign twice: the trade, then the payment."; Candidate D's "Settled as quoted or fully refunded" row; "Cash out pays in {currency}. Your display currency stays the same."; the Stealth recipient hint; the Claim tab's "Sign in and set up Stealth to look for payments sent to you."; the minimum-amount decline's "This route needs a larger amount" title and "Increase the amount and re-quote." hint (the served sentence stays); the Canton readiness note; the high-fee card's "Allow high-fee quotes for this wallet for 90 days." and "You’ll confirm the trade separately."; Candidate D's Public and Stealth captions under the segments that already say them; Buy and Cash out's second "Enter an amount"; and the long explanations on the pending and Stealth result screens (the receipt keeps its title, amount, explorer link and "Safe to close this.").
- Network badges in the token picker are 16 px with a 4 px gap, no longer overlapped; Ramp's payment-app marks are 16 px with a 6 px gap.
- Candidate D: the high-fee reset lives in the wallet sheet (the From card's wallet chip). A host-owned wallet chip opens that sheet without Disconnect when the reset is on, so a framed widget shows no second "Wallet preferences" pill. Classic keeps the reset in the frame's Preferences.
- Candidate D: the tabs no longer move between Swap and the other tabs. The Preferences pill keeps the account chip's 44 px row.
- Report a bug takes two steps (item 531): the button opens a small sheet, and only its Send posts the report, so one stray click sends nothing. The sheet lists the failures this page showed (a declined quote or a failed swap, with its support code, newest first, at most three, kept in memory) and "Other" for the current screen; with nothing to choose it shows only Cancel and Send. The report is the same anonymous diagnostic on the same endpoint (screen, viewport class, look, support code). The sheet also takes an optional kind ("Bug" or "Feedback", neither pressed by default) and an optional note ("Optional note", at most 2,000 characters); each is sent only when given. A Worker older than `kind` and `note` refuses them (400); the widget then sends the report once more without them, as a new submission, so the report is not lost. In Candidate D the sheet uses the look's sheet buttons (sentence case, Send on the coral action) and its toggle reads at full ink; the note field is 16 px so iOS Safari does not zoom into it.
- Canton copy drops "MainNet": "Public receipt", "Matching delivery on public Scan.", "Public Scan delivery does not match.", "Public Scan evidence unavailable.", "Select Canton in your wallet.", "Select a party in your wallet.". The receipt panel's classes are `send-canton-receipt*` (were `send-metatarz*`).

### Fixed

- The support code field under a declined quote and the high-fee card's "Not now" button (and Authorized agents' submit) take the theme's surface, ink and border in every look and theme. They had fallen back to the browser's white control in dark mode.
- An amount that drops outside the route's bounds clears the quote held for the earlier amount. The To field, fee and refresh timer had kept showing the old payout beside "Outside limits".
- Candidate D's Activity (Tokens and History) scrolls inside the card, about the Swap card's height, so a long list no longer makes the host page scroll. Focus rings in the list sit inside its edge.
- The high-fee review has one full-width, centred primary action with "Not now" under it, and one fee row (the all-in fee; the separate breakdown total is gone). While it is open the panel's own submit button is hidden, so it no longer reads "Quote failed" beside the review.
- In a host that reports its viewport, an open overlay grows the frame only to the visible bottom the host measured. The frame had added that room to the height it had already grown to, so after a quote the token picker pushed a 375 x 667 host page into scrolling. A host that offers no room never has an overlay grow the frame past its own current height; the measured height is pinned only when room is offered.
- Candidate D at 375 x 667 in xochi.fi/trade fits without a page scroll on Swap (idle, quoted, confirm), the token picker, Buy, Cash out and Activity: no padding follows the last "Report a bug" row, Activity holds the Swap card's height without counting Swap's in-card report row twice, and its list shortens (to 120 px at least) when the widget would otherwise end past the visible fold.
- The confirm sheet's transfer rows wrap their detail between words: a phone-width sheet no longer split "Ethereum" across two lines.
- The confirm sheet shows its values in the display currency (Preferences, or the host's): with EUR chosen and a live EURe print, "You pay" / "You get" read "€0.80" and the fee "~€0.08 (…)", where they were always in USD beside a host header in euros. USD, or a currency with no live rate, keeps the USD wording. The quote panel's drawer is still in USD.
- The confirm sheet's "You pay" and "You get" rows lay out the same way at every width: the amount on its own line, then the network with the value in the display currency at the right. At 1280 x 800 "You get" had wrapped onto three lines, its network split and its USD value under the amount, while "You pay" kept its USD value on the right. "You get at least" may wrap between words on a narrow sheet; the amount and symbol never split.
- The Activity wallet total and the Transferable strip show the amount without an "At least" prefix when some balances are unread. The number is unchanged, and "Some balances unavailable." still marks the partial read. Quote minimums on the confirm sheet (an `at_least` payout, a long-tail sale floor) keep their wording.
- A token row's network logo in the Activity overview no longer sits on a bordered tile. It is drawn bare and round, like the swap and picker badges, in every theme.

## [0.19.1] - 2026-12-20

### Added

- `WidgetSettings.deployment` (`"production"` or `"staging"`) says which deployment a build is. A staging build keeps its staging-only surfaces (the deployment `look`, World ID in `credentialProof`) whatever Peer environment it trades on, so staging can run Ramp on Peer production, the only environment with offers and the only one whose API signatures Peer documents. Unset keeps today's rule: staging only when `peerEnvironment` is `"staging"`. Any other value fails configuration.
- `widgetLook()` returns the deployment look this document's settings resolved to, so a host can check its own configuration (for example, that its staging build on Peer production still gets Candidate D).

### Changed

- The host hears how a Ramp operation ended. A Peer refusal before any deposit (`quote_expired`, `quote_changed`, `capability_unavailable`, `provider_declined`) is final (`recoverable: false`) and sends `ramp:terminal` with `peer: "failed"`, so a host's "Buy or cash-out in progress" notice clears. Before, it sent `ramp:status` `failed` and nothing after. A failure with funds at stake is recoverable and sends `ramp:recovery-required` with its code: USDC still in a deposit, a reverted wallet step offering `recover_peer`, or a purchase whose intent was signaled and then expired (fiat may have been sent). That purchase keeps its warning ("Expired. Paid already? Contact Peer support.") until the buyer closes it with **Didn’t pay. Close** (`recover_peer`), which makes it final so a new purchase can start. A Buy or cash-out abandoned before anything was submitted also sends `ramp:terminal` with `peer: "failed"` and no failure report (`abandoned()`): a Buy whose checkout could not start ("Nothing sent"), one superseded by a retry, a new quote or amount, or a closed view, and an approved cash-out left before its deposit step (New cash-out, a wallet change).
- A cash-out whose estimate lapses or changes between wallet steps no longer fails into "New cash-out". Every step after Confirm reads the estimate again, including a lapse that lands during Peer's readiness read and a change inside the window. Unchanged rate, fees and bounds continue with no extra prompt. Changed terms show once on the order card ("Estimate changed. Now about 24.25 USD. Nothing sent."), and one **Confirm new estimate** click adopts them and goes on to the wallet step they were holding. Nothing is signed meanwhile. Peer provider: `MakerEstimateChanged`, `orderStatus().estimate`, `acceptEstimate(id, capabilityRevision)`, which refuses (`quote_changed`) any estimate other than the one shown.
- Candidate D Ramp (Buy and Cash out) says each thing once and keeps the payment-app sheet from scrolling. The status line under the amount ("Enter an amount", "Checking…", "Peer unavailable. Try later.") stays for screen readers only when the payment-app row already shows the same words. The row drops its "+N" logo badge when it already states counts ("13 unavailable"). The sheet's unavailable apps start collapsed with their count ("Unavailable apps (13)"). Classic is unchanged.

### Fixed

- Cash out no longer fails "Estimate expired. Nothing deposited." while the estimate on screen is still valid. The Peer provider timed every later check (approve, prepare, each wallet step) from the payout-app list's offer, read before the estimate, so the review lost the time discovery and the user's pick had already used: about 15 s of a 30 s window on staging. It now keeps the offer the estimate itself read, so the window is the one the review shows.
- A refused cash-out approval reads once, on the order card ("Estimate expired. Nothing deposited.", "Terms changed. Nothing deposited.", "Finish account setup in Peer. Nothing deposited."). The red "Estimate changed. Get a new one." line under every refusal, which contradicted the card, is gone. Each refusal still reports one coded failure at review: `estimate_expired`, `estimate_changed`, `setup_required`, `capability_unavailable` or `provider_declined`.

## [0.19.0] - 2026-12-20

Pins the `@xochi/signer` 0.16.0 and `@xochi/client` 0.13.0 releases (SPEC 0.19.0, item 523). No other widget change since 0.18.9.

### Added

- The confirm surface shows a firm long-tail quote's verified sale (`intent.longTailTerms`, `LongTailTerms`), two rows only (owner decision): "Sale", the minimum proceeds in the allowlisted decimals with the registry symbol ("At least 0.0021 WETH"), and, on a same-chain public order, "Paid in sale", the in-sale payout and its recipient ("0.002 WETH to 0x0000…bEef"). Nothing there is read from the raw quote. `confirmSheetFit.browser.test.tsx` holds the confirm sheet with both rows and a Permit2 approval note at a 375x667 phone viewport: header and Cancel / Confirm stay on screen, the page does not scroll.

### Changed

- Pins `@xochi/client` 0.13.0 (was 0.12.2), which sets `IntentState.longTailTerms` and runs `@xochi/signer`'s `assertLongTailFirmQuote` on every firm long-tail quote at ingest and before each wallet prompt (SPEC 0.19 §2.3: orderId recompute, proceeds-token allowlist, proceeds floor). `TRUSTED_LONG_TAIL_SELLERS` still ships empty, so no long-tail quote is signable yet.
- Pins `@xochi/signer` 0.16.0 (was 0.15.0), the signer the workspace `@xochi/client` now requires (`^0.16.0`), so one signer resolves. The widget passes no `longTail` signing context itself; the client's new `MachineConfig` fields are optional.

## [0.18.9]

### Changed

- The account mark in Candidate D's wallet overview (Activity) and Send's recipient chip is the account's jazzicon, the generated identicon MetaMask shows (an in-repo port of `@metamask/jazzicon` 2.0.0 that draws the same picture; ISC and MT19937 BSD-3-Clause notices in `licenses/`), with a verified name's avatar over it. It replaces 0.18.8's 2x2 block. The jazzicon paints at once and stays underneath, so a slow, missing or broken avatar never blocks the row or leaves it blank.
- The connected account's avatar comes from its ENS, GNS (.gwei) or WNS (.wei) `avatar` record: an https, IPFS, IPNS, Arweave or inline image, or an NFT (ERC-721 or ERC-1155) shown only while the name's address owns it (ENSIP-12). IPFS goes through ipfs.filebase.io, since ipfs.io and dweb.link stopped serving content; for ENS names, metadata.ens.domains is the second source.
- A recipient's avatar loads only through metadata.ens.domains (ENS names), never from a host the payee chooses, so a payee cannot log senders' IPs; GNS and WNS recipients and Recent recipients show the jazzicon and look nothing up. Records naming http:, IP literals, localhost or local-network hosts are refused; images and metadata go without cookies or referrer; metadata is capped at 256 KiB. README "Account avatars: network egress" lists what the page contacts.
- Avatar answers are cached for the session; a lookup that could not finish is retried on the next mount. Failures are logged by service and cause, without names, records, URLs or addresses. The overview's account name carries the full address as its title.
- Primary-name lookups (the overview's, and a pasted recipient address's) and recipient lookups that end unavailable now log their cause instead of dropping it.

### Fixed

- High-fee review (off by default): amounts read at each token's decimals with the quote headline's precision instead of every base-unit digit, the receive field shows the reviewed payout instead of 0 while the card is open, and an open review is not re-quoted for the same trade (each firm quote holds venue inventory until expiry) until it is acknowledged, dismissed or expires. A non-zero amount below display precision reads "<0.000001", never 0.
- A new Stealth address asks the wallet nothing until the user confirms the key setup. The first click on the swap action only turns it into "Confirm Stealth setup"; the second asks for the key signature. Any amount edit or change of route, wallet or settlement disarms it. A double-click, a fast second click (under 500 ms) or a held Enter does not confirm it, and screen readers hear the armed state. A failed setup now reads once, in the panel: the toast that repeated it is gone.
- A declined Stealth key signature reads "You declined in your wallet. Nothing was sent." Wallet library errors (viem, wagmi) no longer reach the panel verbatim with their details and version.
- The swap flow sheet fits the frame it opens in. In xochi.fi/trade's iframe (sized to the card) the confirm sheet was taller than the frame, cutting off its title and Close at the top and its actions at the bottom. The sheet is now capped to the frame, scrolls inside itself, and keeps its header and Cancel / Confirm actions pinned; the host page does not scroll.
- The Stealth recipient sheet names an address that has not set up Stealth receiving once: the chip that repeated it beside the reason is gone.

## [0.18.8]

### Fixed

- Candidate D's wallet overview (Activity) shows the account's identicon beside the address. 0.18.x shipped the design comp's image placeholder, a box crossed by a diagonal hairline, which read as a broken image. The mark is now a 2x2 block coloured from the address, the same hue Send's recipient chip derives (`AddressMark`), and is not rendered without an address. It is decorative only, not a look-alike address check: many addresses share a colour, so compare the address text.

## [0.18.7]

### Fixed

- Candidate D's wallet overview values every held token at the same instant. The price history endpoint prints each symbol a few seconds apart, and summing by exact timestamp drew partial portfolios: a sawtooth that dropped toward zero and a change figure that was wrong (+12.30% on a flat day). Prints within half the typical spacing now form one sample; a missed print carries forward, a series that starts late holds its first price, and zero prices are skipped. The line takes the trend's colour over a fading fill, scaled to the data.
- The Public / Stealth / Shielded cells fit their 34 px well: two 14 px lines in place of the inherited 1.7 line height that pushed the values and cell borders through the bottom edge, and a 6 px gap between the signal bars and the labels. Below a 340 px overview the bars give way to the labels, and the narrow-width rules now apply (the overview is their query container; nothing answered them before). There the range chips shrink to 24 px but keep their 8 px gap.
- The Tokens / History underline sits on the section bar's hairline. The Activity panel's 44 px floor for `.type-btn` had made the tabs 44 px tall in their 30 px bar, so the underline landed on the first token row; the overview's tabs keep the owner-approved compact exemption. On phones the two tabs keep their width instead of splitting the bar.
- Stealth claims recognise the Worker's already-claimed answer (409, `error_category: "already_claimed"`). 0.18.5 matched only Riddler's 400 `details.reason`, so on staging a claimed payment kept its Claim button, counted as claimable and showed the refusal as an error.
- A Stealth payment whose balance is below its announced amount is listed without a Claim button and outside the claimable count, with the standalone claim guide: the sponsored claim moves exactly the announced amount and cannot succeed. Dust left after a claim (such as an address-poisoning transfer from a lookalike of the payer), fee-on-transfer tokens and over-announcing senders read this way, and those funds stay visible.
- An already-claimed row that still holds a balance says the rest is not part of the payment and links the standalone claim guide.

### Changed

- Scans skip a Stealth announcement this browser claimed once the claim is 12 blocks deep with a successful receipt: no factory call, no balance read, no prepare. An already-claimed answer is remembered by stealth address and only while the balance stays below the announced amount, so a reused address cannot hide a second payment. "Scan older blocks" reads past every mark and clears any the chain disproves. Only viewing-key-keyed hashes are stored, at most 1000.
- Pin `@xochi/client` 0.12.2, which keeps a `liquidate_then_pay` route row that offers a private mode (SPEC 0.18.0 §6.1).

## [0.18.6]

Tagged but never published: the release refused because the pinned `@xochi/client` 0.12.1 predated the route model on `main`. Its changes ship in 0.18.7.

## [0.18.5]

### Fixed

- Stealth claim prepare responses with structured `details.reason: "already_claimed"` reconcile the source as terminal: the payment reads “Already claimed” without another Claim action, claimable counts include only actionable rows, and settlement summaries refresh without treating the server response as a retryable error.
- Candidate D keeps Stealth funds in Claim instead of adding the full claims panel to Transfer → Receive. Receive switches compactly between the Stealth and wallet addresses, Swap retains its secondary Receive with Stealth action, and classic keeps its existing combined Receive layout.
- Candidate D’s first-run guide is visibly labelled in the original 44 px header footprint, with its progress underneath, so it remains discoverable without squeezing the settlement choices or adding inner scrolling.
- Pin `@xochi/widget-lib` 0.17.1 so published consumers receive the Peer identity bridge export introduced on `main`.

## [0.18.4]

### Fixed

- Candidate D keeps Receive with Stealth secondary inside the recipient picker, replaces the workflow-looking guide label with an accessible question-mark trigger and in-popover progress, keeps Trust readable, and distinguishes Stealth recipients from Shielded balances at the privacy decision. The privacy rail still fits without inner scrolling, and classic remains unchanged.

## [0.18.3]

### Fixed

- Recipient QR scanning explains why it needs the camera, offers manual entry or paste, and requests permission only after the explicit Start camera action. Rendering or opening Activity never requests camera access.

## [0.18.2]

### Fixed

- Staging's Open simulator link now deep-links the IDKit request through simulator.worldcoin.org instead of opening the raw connector URI.

## [0.18.1]

### Added

- Candidate D shows a compact, wallet-scoped first-swap checklist from the Market row. Its body portal does not resize or scroll the trade card, and completion or Hide guide stores one local flag for that wallet.
- Candidate D adds concise first-use clues for Stealth, Trust, activity, transfers and the two wallet signatures. Staging World ID directs holders to the simulator and gives specific recovery copy for malformed answers, timeouts, declines, missing wallet prompts and rate limits.

## [0.18.0]

### Added

- Candidate D's connected Activity tab now presents a compact wallet overview with current-token historical value, privacy split, 36 px full-row token actions, and separate Tokens and History views. Verified ENS, GNS and WNS primary names replace the shortened address when available; classic remains unchanged.

## [0.17.3]

### Fixed

- Cash out uses the payout currencies supported by the payment app while preserving the display currency.
- When spendable Base USDC falls short, review available funding routes and return to the saved draft with updated balances and payout options.
- Leaving Swap cancels obsolete quotes. Returning keeps recovered order receipts in place until the amount changes or the form resets.

## [0.17.2]

### Added

- Report a bug from the widget with screen, layout, size and an optional support code. Retrying reuses the same submission ID.

### Fixed

- Open Receive from a Stealth swap without losing the swap draft. Share a cached address while locked and distinguish unlocking from first-time setup.
- Recipient hints follow the available destinations and explain when to choose Send with Stealth for a registered wallet.

## [0.17.1]

### Fixed

- Receive shows “Open MetaMask to review the request.” while Stealth setup is pending for a connected mobile MetaMask user on a first-party host that supplies the hint. Retry remains an explicit action.
- Swap binds the quote to the chosen Stealth destination and payout chain. Changing the amount while setup is pending cancels that selection. Choosing an address still requires a separate confirmation to swap.

## [0.17.0]

### Added

- Default-off `highFeeAcknowledgementLive` host setting to review and save a wallet’s high-fee preference before regular confirmation, and reset it from Preferences.

## [0.16.1] - 2026-12-15

### Fixed

- Candidate D keeps a visible gap between compact payment-provider marks and grows an open Buy or Cash out route sheet to its measured content in an embed, avoiding cramped logos and unnecessary internal scrolling while preserving the existing route choices, copy, focus return and narrow-viewport scrolling.

## [0.16.0] - 2026-12-14

### Added

- A deployment can allow the closed `embedPresentations: ["candidate-d"]` value. Only a frame whose typed embed config also requests that presentation uses Candidate D with production API and Peer settings; the deployment-wide `look` remains staging-only, and an embed that omits the presentation remains classic.

## [0.15.1] - 2026-12-14

### Changed

- Candidate D: Payment app and Payout app show the supported provider marks as a compact stack. Hover or keyboard focus previews the concrete catalog or live availability, while click/tap opens the focus-trapped picker; guest, unchecked, no-offer and unavailable states stay distinct and come from the existing catalog and live rail cards. Classic is unchanged.

## [0.15.0]

### Changed

- Complete wallet sign-in through the relay proof challenge while preserving direct sign-in and matching the verified wallet to the requested wallet. Pin client 0.11.0 for proof-aware Tron allocation retries.

## [0.14.0] - 2026-12-14

### Changed

- Buy and Cash out now use a compact payment-app picker. Choose an app from the list to return to the form with that app selected (#469).
- Every origin pull is pinned client-side: `PULL_RECIPIENTS` is always `@xochi/client`'s `TRUSTED_PULL_RECIPIENTS` narrowed by `solverPin`, so a quote whose ERC-3009 `to` or Permit2 `spender` is not pinned for its origin chain and method is refused at ingest, before any wallet prompt ("This quote did not match the requested trade, so it cannot be signed."). The approval-step `SOLVER_PIN` is derived from the same lists.
- `solverPin` is optional and only narrows: a listed address the pinned set does not hold is dropped, and a list left empty refuses that method. `requirePin` is deprecated; an empty `erc3009Allowlist` without `requirePin: true`, which used to leave ERC-3009 unpinned, now keeps the pinned ERC-3009 list. Hosts that list addresses should check them against `TRUSTED_PULL_RECIPIENTS`: one it does not hold is ignored. Needs the next `@xochi/client` release (`TRUSTED_PULL_RECIPIENTS`).
- Candidate D (staging only): nothing scrolls inside the widget at any step (owner rule): at 390x720, 390x844, 1280x720, 1440x760 and 1512x830 every step of every tab fits, and only the token picker's list scrolls. The Swap card stays 440 px wide on desktop and its quote stacks under the amounts (no 760 px split); the Ramp tiles are one 44 px line each; Transfer's and Buy's forms take the look's tighter rhythm. Help is an (i) button (`InfoTip`, WCAG 1.4.13: click, tap, Enter or a moving pointer opens it, never one resting where it appears; the pointer can move onto the note; Escape closes it from anywhere and stops there; it closes when focus leaves it, on a pointer down elsewhere (a press on the note's own text keeps it, so the text can be selected) and when the window loses focus; `aria-expanded`, and `aria-controls` and `aria-describedby` while open; a 44 px tap) in place of every "what it reveals" disclosure, How it works, the fee breakdown and the World ID caption.
- Candidate D: the Trust picker is its content's height at every step (no band of empty panel); the frame is held at the tallest step while it is open, across a network switch's remount too. Its network menu sits in the title's line (shown and fixed while the wallet is on a proof chain, so Prove no longer makes the panel jump); the "Prove: ..." strip shows only when the server names a tier or a lower fee; the issuer's pick, "Soon: ..." and what the record reveals are (i) notes; the proof choice and the rules share one row; with a proof, a provider that did not sign is its mark alone and World ID is listed with Connect. The step's status takes the footnote's line under Prove, the confirm step stays on screen through sending (Send proof reads "Sending..."), and World ID's own steps (disclosure, QR, approval, failure) take the picker's body.
- Candidate D: a held proof's Trust row is the rules' mark with a check over it (the EU flag for EU rules; UK and UAE rules have flags too), then "Trust: Valid" (the key stays at every size, including the real 440 px card's narrow settlement column; the signers' marks give way where needed, and the picker names every signer), and a one-line tip (`EU rules · 23h left`).
- Credential proof (both looks): one honest label for what a credential proves: "Test (no KYC)" for a test credential and "Human (World ID)" for a World ID one, in the receipt, the Trust row and the confirm step (never "basic KYC" for either). The confirm's line is "Permanent public record on <network>; costs gas." ("New permanent record ..." for a renewal).
- Candidate D: the token picker's head is one search field ("Search or paste address") with Close beside it, then a row of network chips (All, chosen by default, a chip per served network's mark, More for the rest) in place of Popular.
- Candidate D: the Trust row sits on the settlement caption's line (Market, the one order type, is not drawn); the quote rows drop their headline for the wallet itself and the Route row, and read "Fee (incl. network)" and "Gasless · 2 signatures"; each side states its value in dollars under the amount (live prices only); the To side and the recipient menu name a Public payout to the wallet by the same words, "Your wallet (0x60FB…7ef0)", the address never split across lines; Stealth's menu offers "Your wallet" first and "Paste stealth address"; the switch between the sides is a square.
- Candidate D: Activity keeps the swap card's height, and its history stays shut under a History toggle until asked for. Transfer's Send or Receive and Wallet or Stealth funds show which is chosen, the second named "Pay with"; the network below it is "Network" (was "Pay from").
- Mobile signing tip (both looks): shown only after a signature fails for a reason other than a decline, or goes unanswered for 45 s (a WalletConnect request that never reaches the wallet), as one line ("Wallet not answering? Try Safari.", Copy link, dismiss). It names Safari on iOS and Chrome on Android, and never shows in the browser it would name.
- Reduced motion (both looks): movement stops and fades stay; spinners keep turning, slowed, so status still reads.
- Candidate D: the quote box draws at most one line above its rows. The gap to market (or a stablecoin shortfall) is that line, and its parts (Fees, Spread, Total vs market, the rate, the market reference and what to do) sit behind its (i); graded fees say why they are marked on the Fee row (`Above usual`, or `High` when severe); the rate row shows only without a gap line, its market reference behind an (i). Rows are 24 px. The tallest quote fits 1280x720 under xochi's header (a browser test holds it).
- Both looks: an empty settlement caption or one holding only a screen-reader announcement takes no space; text-only lookup, recipient and route messages keep their bottom spacing.
- Stealth key warning (both looks): "Sign only on xochi.fi: it controls Stealth funds." (was "Only sign this on xochi.fi: it controls your Stealth funds."). In Candidate D it takes the full width on its own line under the Trust row, one line on the 440 px card, instead of wrapping to three in the caption's share of the line.
- Candidate D: the Trust receipt's Unlocks and Record rows wrap instead of cutting "(staging)"; the network menu says "Eth Sepolia"; World ID's action is "Continue" (the row names World ID).

### Fixed

- Trade (both looks): the section bar no longer widens to 760 px behind Ramp or Activity after a quote; a split receipt in a hidden panel is ignored (`launch.css`, `embed-frame.css`).
- Token picker (Candidate D): a dust balance reads "<0.0001" or its two figures, never "5e-10".
- World ID: a refused IDKit result logs which fields failed (never their values) and reads "World ID sent an answer this widget cannot use. Try again."

### Added

- Stealth identity v2 behind `stealthIdentityV2Live` (off unless exactly `true`; no deploy sets it). With it on, a wallet with nothing on this device is never asked to sign the stealth message: `useStealth.createIdentity` prepares a random identity sealed under a new passkey, then persists it after the user confirms saving both the recovery code and backup. Later setups unlock it with the passkey alone. A wallet this device knows from v1 keeps the signature, for its existing payments. Off, nothing changes. Design, open items and the strings awaiting approval: `docs/stealth-identity-v2.md`.

## [0.13.0] - 2026-12-14

### Added

- Stealth Funds (both looks), gasless stealth stage 0 (Riddler item 416):
  - A claim pays a fresh private address of your own keys by default: the payment's restealth `P''` (`@xochi/signer` `restealthDestination`, `@xochi/spec` SPEC §2.4; a legacy payout restealths from its owner `address(P')`). "Send to: Private address / My wallet"; "My wallet" is the opt-in, with one line: "Links this payment to your wallet." A private claim is not recorded as a claim to a wallet (no Cash out mark).
  - Claim all gives each payment its own claim: its own prepare, op, signature and, when private, destination. Never Riddler's multi form. Claims are spaced by a random 30 s to 15 min (`crypto.getRandomValues`), shown as "Claiming privately… N left" with Stop. "Claim all now" is the opt-in, with one line: "Claims sent together can be linked." Spacing lasts for the session; a reload stops it.
  - Funds at your own restealth addresses are listed under "Held privately" (recomputed from the payouts the scan matched, every hop, nothing announced). Riddler sponsors claims of its own payout records only, so they are listed, not claimable here; `docs/guides/claim-without-xochi.md` spends them. A "How to move them" link opens the guide's "Held privately in the Xochi app" section.
  - A payment announced but not final yet (announce v1 on 42161 waits for L1 finality) shows "Payment arriving" instead of "No stealth payments found". Needs the Worker's `includePending=1`; an older Worker returns no pending rows.
  - An `eip7702` first claim recomputes the authorization digest, checks the delegate against `TRUSTED_7702_DELEGATES` and the chain against the payment's (never 0), and when the Worker forwards Riddler's tuple and digest, refuses one that differs. A 422 on such a first op (the signed tuple went stale because someone landed it first) prepares again, once, and resends the new op, which carries no tuple.

### Changed

- Wallet prompts (#438): Permit2 approve-once is the default (`usePermit`): a short allowance is approved for `maxUint256`, so the next swap of that token needs no approve transaction; untick "Unlimited approval" for the exact amount, and nothing widens that choice back. Every approval and pull is still pinned to the canonical Permit2, and each pull still needs its own signature. The confirm modal says "You'll sign twice: the trade, then the payment." for a quote with a pull and no approval first.
- "Only sign this on xochi.fi: it controls your Stealth funds." shows before every Stealth key signature (swap panel, Receive, the onramp route, Stealth Funds). The signed message is unchanged (#438).
- Pin `@xochi/signer` to `0.14.0` (restealth and StealthSweeper helpers; no trusted sweeper ships), `@xochi/client` to `0.9.0` (served EIP-712 type lists pinned at ingest) and `@xochi/widget-lib` to `0.14.1` (`claim_op_refused` in `DIAG_CODES`).
- Wallet sign-in (Activity, deposit routes) is EIP-4361 (Sign-In with Ethereum). The challenge asks for the wallet's chain id and the origin of the page the wallet is connected to. That is this page, or a first-party host when the wallet is relayed from one. The widget signs only a message whose Domain, URI, Chain ID, address and nonce match that request and that has not expired, so the wallet can warn when another site asks. A wallet relayed by a host not on `firstPartyHosts` is refused before any request, as Stealth is. That includes es.xochi.fi, which production does not list. Needs the Worker from xochi#1016. Against an older Worker, the plain-text message is signed as before, but only in its exact layout for this wallet and nonce. That fallback goes when the Worker drops its legacy form, by 2027-01-31 at the latest; a test fails after that date. The domain check protects against a lookalike site only from then, because until then such a site can request the legacy form itself.
- Stealth Funds (both looks): both scheme-1 matchers always run, `address(P') == announced` first, then the counterfactual under `TRUSTED_STEALTH_FACTORIES` (42161 included), on every chain that pins a Simple7702 delegate. `stealthPayout` is deprecated and ignored: Riddler switches payouts per chain (`XOCHI_STEALTH_PAYOUT_CHAINS`), and a build that hides `address(P')` payouts strands them. `stealth-matchers.test.ts` fails if either matcher goes. Delegate-only chains (Base Sepolia, 84532) are scanned when the host's wagmi config has them.
- `useStealthClaim`: `claim(payment, destination)` and `claimAll(destination, { now })` take `"private"` or an address; new `held`, `arriving`, `claimAllProgress`, `stopClaimAll`. Needs `@xochi/client` 0.8.0 or later (42161 and 84532 in `TRUSTED_7702_DELEGATES`).

## [0.12.0] - 2026-12-14

### Added

- Preferences: country and currency, with round flags (flag-icons 7.6.0, MIT; `licenses/assets.json`, `THIRD_PARTY_NOTICES.txt`). Framed, the widget follows the host's choice (`locale` / `country` URL keys, then `xochi:preferences` from `XochiWidget.updatePreferences`) and shows no picker. Opened directly, a compact `[flag] EUR` chip on the top row opens the same sheet as the Xochi site, saved in this browser only (`xochi_widget_preferences`). Defaults come from the browser alone (languages, `Intl` locale, time zone). Language has no row until translations exist: it is detected, never saved, and sets `<html lang>` (`zh` as `zh-Hans` / `zh-Hant`). The currency (USD, EUR or CHF) shows Transferable values in EUR or CHF from the live EURe / ZCHF print (USD when none is live) and presets Cash out's payout currency; Buy stays USD.

### Changed

- Pin `@xochi/signer` to `0.13.0`, `@xochi/client` to `0.8.0` (liquidity declines say what the route takes: "Up to ~$X on this route", `0` as "No liquidity on this route"; 42161 in `TRUSTED_7702_DELEGATES`) and `@xochi/widget-lib` to `0.14.0` (Peer extension bridge, preferences).
- Stealth Funds (both looks): under `stealthPayout: "eip7702"`, standard `address(P')` payouts are also scanned on Arbitrum One (42161), which `@xochi/client`'s `TRUSTED_7702_DELEGATES` now lists. Claims there work once Riddler switches 42161 to `eip7702`; until then 42161 payouts stay SimpleAccount.
- Buy in a frame uses the host's Peer extension when a first-party host lends it (`@xochi/widget-lib` `peerExtension`): readiness, connect and capture go through the host, and Buy completes in place with no handoff. Without it (any third-party host), a missing extension offers "Open Buy", which opens the widget origin in a new tab (`target="_blank"`, `rel="noopener"`) instead of replacing the host page.
- A framed Buy waits up to 1 s for a late `peer#initialized` before reading its own extension, as a standalone page does, so an extension that injects into the frame is detected.

### Fixed

- Trade/Buy: offer state is said once. Expired offers show one "Offers expired" line and one Check again, with no "Results expired" card and no "Expired" on every rail row. A purchase under way (after Confirm purchase) shows only its quote and status, so expired discovery around it no longer reads as "No payment apps available" next to a live quote. "No payment apps available. Check again or try another amount." is now "No payment apps for this amount", and the Lookup failed card no longer repeats Check again.
- Trade/Buy: purchases work again. Peer's `/v3/sign` refuses unauthenticated requests (HTTP 401), so Confirm purchase stopped at "Peer sign-in required". Peer requests are now signed with the connected wallet (Peer's documented `X-Peer-Wallet-*` headers: one `personal_sign` per request, as Peer accepts each signature once). A wallet whose payment account Peer has not verified for the rail gets "Verify your account in Peer" and **Verify in Peer**: the Peer extension captures the account, Peer's attestation service signs it to the wallet, and one wallet signature enrolls it; a fresh quote then checks out with one signature and the transaction. The interim "Peer sign-in required. Not supported here yet. Nothing sent." line is gone. Checkout signals with Peer's signed service fee only when it leaves exactly the reviewed USDC; any other fee is refused before the wallet transaction. A smart-contract wallet stops before any Peer signature with "Peer doesn't support smart wallets". A purchase resumed after a reload reads its payment instructions with one wallet signature, only when the buyer clicks Check status (Peer now refuses unsigned payee reads), never on load. Production only; Zelle cannot enroll (its identity action is bank-specific). Added `/preview-buy-live.html?live`, a read-only check against Peer's production API with a throwaway, unfunded key.

## [0.11.0] - 2026-12-13

### Added

- Trade (both looks): a liquidity decline that names what the route takes (axol-io/Riddler#1601, the Worker's `X-Xochi-Liquidity-Hint-USD`) reads "Up to ~$X on this route." with a "Use $X" button that re-quotes at that amount (converted at the live price, a USD stable at $1, rounded down; no button when no price converts it). At `0` it reads "No liquidity on this route. Try later." with no button. No explanation and no Retry beside either, and never a privacy-mode switch. It replaces "This route may support about $X at the last check." under the generic liquidity copy. Needs `@xochi/client` with the widened hint ladder.

- Stealth Funds (both looks): scans and claims Arbitrum One (42161) payouts, following `@xochi/client`'s `TRUSTED_STEALTH_FACTORIES`. A 42161 claim is prepared, signed in the widget and submitted (`/api/stealth/claim/prepare`, `/api/stealth/claim/submit`); a test fails if the widget builds the server-signed claim path, however it is spelled. Under `stealthPayout: "eip7702"`, standard `address(P')` payouts are scanned only on chains with a trusted 7702 delegate (Ethereum, Base), so 42161, which lists none, shows no payout its claim would refuse.

### Changed

- Pin `@xochi/signer` to `0.12.0` and `@xochi/client` to `0.7.0` (receive amounts, `exact_output`; Arbitrum One in `TRUSTED_STEALTH_FACTORIES`) and `@xochi/widget-lib` to `0.13.0` (room).
- Trade (both looks): Stealth key setup is part of the swap action, not a step of its own. The "Sign once to set up Stealth." line and the separate "Set up Stealth" button are gone. With Stealth chosen and no keys for this wallet, the main button keeps its swap label. One click asks for the key signature, quotes Stealth, and opens the review, where Confirm asks for the intent signature. The key signature is asked once per wallet session (`initializeKeys` is single-flight). A wallet whose meta-address is already cached is not asked for it again.

### Removed

- Trade (both looks): Stealth never suggests a public send. The "Use Public instead" buttons are gone from the setup line, the Stealth recipient check (both recipient sheets and the To caption), the "Stealth isn't available for this route" notice (which now reads "Try another route." when the solver gives no reason), and the solver-rejected request. The "or use Public instead" clause is also gone from the stablecoin-shortfall note, and the setup-failure toast now reads "Stealth setup failed.".

### Fixed

- Trade and Activity (both looks): a stored swap whose status read is the Worker's 404 is no longer polled. The widget writes a swap at `executing` before the execute request goes out, so an execute the Worker never accepted left a record over an unsigned quote that the Worker's quote sweep deletes 30 minutes later. That record was then held: it was polled every 4 s for the 10-minute poll ceiling on every load, logging a 404 to the console each time, and reopened into a flow modal that never resolved. Now, with no transaction hash (the Worker never accepted it) the record is removed from the activity log, and it is never shown as failed. With a hash (a row purged after 90 days) it is kept, marked `statusUnavailable` and never polled or resumed again. A Ramp signing row is unchanged. Resume now reads the status once before reopening the modal and does not reopen it on a 404.
- Trade (both looks): Receive takes a typed amount on routes whose capability row says `exact_output` (item 404), which 0.10.0 announced but never did: it pins `@xochi/client` 0.6.0 and `@xochi/signer` 0.11.0, both tagged before receive amounts merged, so a route never resolves as exact-output and Receive stays read-only on every route. The fix is the dependency releases, `@xochi/signer` 0.12.0 and `@xochi/client` 0.7.0, which this release pins. `release.yml` now refuses a package whose `@xochi/*` pins do not carry the source its tests ran on (`scripts/verify-released-prerequisites.mjs`).
- Trade (both looks): the Connect wallet button, the swap-direction button and the Public / Stealth / Shielded buttons are `type="button"`, so a host form around the widget is never submitted by them.
- Trade (both looks): until the capability matrix answers, the receive token is an inert dashed ring (busy, "Loading the receive token" to a screen reader) in place of a token, instead of USDC on Arbitrum, which the matrix then replaced (with Stealth, by a served Stealth chain such as Ethereum). It takes the settled face's box (Candidate D's token face, classic's pill), so neither the token nor the amount beside it moves when it settles.
- Candidate D (staging only): in the Trust picker, content scrolled under the pinned Prove or Send proof fades into the panel above a hairline edge, in dark and light alike, while there is more below; it was a dark shadow that barely showed on a dark ground, so a line cut above Prove read as clipped.
- Candidate D (staging only): the screening providers sit on one 44 px line (they took two rows, 88 px, at 440 px wide); where the names do not fit, a long name wraps inside its own row. With the tighter section spacing, the first step fits the card at 1280x720 (it scrolled 71 px there), so the 0.10.0 note that every desktop step fits now holds for it too.
- Credential proof (both looks): a wallet's own refusal reads for what it was asked: "Your wallet could not sign." for the credential request and "Your wallet could not switch to <network>." for the network, and "Your wallet could not send it." only for the proof's send.
- Candidate D (staging only): World ID's refusals each say what happened. A failed proof reads "World ID did not accept this proof."; a World ID that already verified a wallet "This World ID already verified a wallet here." (the issuer's own one-human check; the same words when World App reports it); a busy or rate-limited issuer says so with the picker's words and time ("The credential service is busy; try again in a few seconds.", "Too many requests from your network; try again after 9:40 PM."), and Try again waits until then.
- Candidate D (staging only): on a host that opts in to room (`@xochi/widget-lib`'s `viewport: { room: true }`), the frame grows into the visible space the page leaves empty below it while the Trust picker needs it, never past the fold and not into the host's own content there nor under a bar the host pins at its foot that the host can detect (best effort; `@xochi/widget-lib` README "Overlay viewport"); the picker scrolled over that space left empty (about 170 px at 390x844). Room needs `@xochi/widget-lib` 0.13.0 on both sides; this release pins it. With an older host the frame stays the card as before.
- Under `ground: "host"` (both looks): an open picker, sheet or dialog paints only its own panel, and the widget under it is hidden, so no square column of the frame's ground shows above, below or beside the rounded panel (a 12 px band at 1280x720, a box edge under the Trust picker at 390x844).

## [0.10.0] - 2026-12-12

### Added

- Trade (both looks): on a route whose capability row says `exact_output`, the Receive field takes a typed amount. It is quoted exact-output and the Pay field fills with the input the solver sized; elsewhere the field stays the read-only payout. A flip keeps the typed number with its token on every press: as the input on the pay side, and as the exact payout on the receive side where the route serves exact-output (else the exact-input stand-in below). Ten flips alternate between two quotes with no drift. A guest who chooses Stealth and types a receive amount keeps it and is asked to connect a wallet.
- Opt-in host ground (`ground=host`, `@xochi/widget-lib` "Ground"): a host whose page suits the widget's theme passes `ground: "host"`, and the frame paints only the widget, so the 800 px frame no longer shows as a slab against the host page (the card is 440 px). Hosts that do not opt in keep the frame's own opaque ground, exactly as before. With the opt-in, the card, the classic Swap / Buy / Cash out bar and every picker and dialog keep an opaque ground in any theme, pickers and dialogs cover only the widget's column, and toasts sit beside the card. `applyInitialWidgetTheme` applies it from the URL, and `createXochiWidget` keeps such a frame invisible until it is ready, so the host never sees the frame's own ground, not even on a cold load.
- Configurator: Appearance has "Around the card: Your page", which writes `ground=host`; the preview then drops the frame's shadow, says "Loading preview" while the frame is still invisible, and offers Retry when the preview fails to load.
- Setting `longTailDeployment`: the Riddler deployment behind this host's Xochi API (its base URL). It selects that deployment's sellers in `@xochi/client`'s `TRUSTED_LONG_TAIL_SELLERS`; unset, no long-tail seller is trusted.

### Changed

- Pin `@xochi/widget-lib` to `0.12.0` for the `ground` param and `@xochi/client` to `0.6.0` for receive-amount quotes and the long-tail seller allowlist.
- Long-tail sales (`@xochi/client` 0.6.0): a firm long-tail quote is signable only when its Permit2 spender is pinned in `TRUSTED_LONG_TAIL_SELLERS` for the deployment `longTailDeployment` names. The list ships empty, so none is signable yet; `longTailSellers` now only narrows it, never adds to it.

### Fixed

- Buy: Peer offers no longer sit at "Results expired" after 30 s until Check again. While the Buy tab and the page are visible and no payment app is selected, the rails re-read Peer in the background 3 s before the results expire (the 30 s freshness cap is unchanged), keeping the previous list on screen until the new one lands. One read at a time, at most one every 10 s; hiding the page, switching tabs or changing the amount aborts it. A failed re-read is not retried: the lookup-failed card and Check again show as before. A selected app and its quote are never refreshed underneath the user.
- Trade (both looks): repeated presses of the swap-direction button no longer walk the amounts down. A flip used to put the last quote's payout in the pay field, so each press quoted the previous output net of fees (1000 -> 998 -> 996.004 ...). The pay field now keeps the amount the user entered: flipping back restores it exactly, and flipping it to the receive side pays the payout quoted for it (the quote API prices exact input only). With nothing quoted for the entry yet, the pay field is left empty rather than carrying the number into another token.
- Trade: a quote request superseded by a newer one (a flip, an edit, a leg change) is aborted instead of left in the air; its late answer was already ignored, and is now never fetched to completion. A cancelled request is not reported as a failed quote.
- Trade: on the first connected view with Stealth chosen, "Set up Stealth" appears once, as the main button. The mode caption under Public / Stealth / Shielded shows Stealth's description again instead of repeating it, next to "Sign once to set up Stealth." Stealth stays the default.
- Candidate D (staging only): the Trust picker no longer scrolls inside the host's frame. It is a fixed overlay, so it was capped at the trade card's height (615 px) while Prove, Send proof and their errors grew it past that (up to 833 px at 390 px wide). On desktop (1280x720, 1440x900) every step now fits the card, so the frame never grows: the screening providers are one line of marks and names instead of three 48 px cards (they are not choices), and the strip and footnote lines are shorter. On a narrow phone the widget reports the picker's content height with `xochi:resize`, so the host grows the frame to fit and shrinks it back when the picker closes. Classic reports `#root` as before.
- Candidate D (staging only): the Trust picker's tooltips sit under their row; they were offset by the panel's distance from the frame's edge.
- Candidate D (staging only): through Prove and Send proof the Trust picker holds still. The no-proof strip keeps its two-line height while proving; the confirm step sits at the panel's foot where Prove was (it jumped up to 530 px) and takes focus without scrolling; the overlay is opaque, as the token picker's, so the swap card's action no longer shows through. Closing the picker returns focus to the Trust row (it fell to `<body>`), and the confirm step's "What this reveals" is a 44 px tap.
- Candidate D (staging only): closing the Trust picker mid-proof keeps the proof going, and the Trust row says where it is (`Proving...`, `Send proof by 9:40 PM`). Prove's footnote says sending costs gas before you sign. Not now is a 44 px tap; Prove has a hover; the picker uses the look's warning and link colours, and re-renders each second only while proving counts seconds.
- Credential proof (both looks): a failed send keeps the proof. The confirm step comes back with the reason, so a retry only sends again (no new signature or proof) until Not now or the send-by time.
- Credential proof (both looks): errors say what went wrong in plain words: "Not enough ETH on Base Sepolia to pay the gas", a declined wallet request, or the Oracle's reason. viem's first line, which could end at "reverted with the following reason:" and nothing more, is never shown.
- Credential proof (both looks): the confirm step leads with "Permanent public record on <network>; sending costs gas." instead of keeping that for its last reveal line, and its status line says the proof is ready instead of "No credential proof".
- Candidate D (staging only): on a host that passes `@xochi/widget-lib`'s `viewport` option the Trust picker covers only the visible part of the frame, as the token picker does: on a short phone (390x550) the panel scrolls inside it with Prove or Send proof pinned at its foot, and a control focused under that action is scrolled into view. Without the option the frame still grows to the picker, and it now holds its tallest height until the picker closes, so the action does not move between steps. Focus stays in the picker (on its status line) while it signs, proves and sends. The confirm step names what is being sent (proof, rules, network, picked provider) under its status line.
- Credential proof (both looks): once a send is broadcast it is never offered again. A transaction mined as a revert ends the run with its hash named and kept ("Sent, but it reverted on chain (tx 0x249f..9623). Nothing was recorded; prove again."); a receipt the node cannot serve leaves it pending, and the receipt follows the kept hash. A wrong network, an unreachable RPC or issuer, and the Oracle's reverts each get plain words (no viem chain ids or dashes), and a failed status read uses them too. Classic shows a failed send's reason above Send proof.
- Candidate D (staging only): on a host that passes the `viewport` option the frame no longer grows under the Trust picker; the panel scrolls inside the visible part. Only the actions are pinned at the panel's foot (Prove or Renew; at confirm, Send proof and Not now), and a failed send's reason, or an issuer's refusal, sits inside that pinned block in place of its footnote, so it is never hidden under it. A Renew's confirm drops the choice summary and the receipt's reveal and starts with its own reveal shut, so it fits the card on desktop.
- Credential proof (both looks): a send the sdk could not decode (`UnknownRevert`, as staging's unfunded send arrives) is read by its words: "Not enough ETH ..." for a node's no-funds text, the reason after viem's lead-in, else "The Oracle refused the proof and gave no reason." A node's own failures (InternalRpcError and the like) read "Could not reach <network> ...". A wallet's own refusal (EIP-1193 4100, 4200, 4900, 4901) reads "Your wallet could not send it ...". The receipt's Proven row for a test credential reads "test type 1; no KYC done". The confirm's test-type line reads "type 1 with no KYC done" in both looks (was "type 1 (test: no KYC done)"), and classic shows a failed send's reason in the confirm step above Send proof.
- Credential proof (both looks): an issuer's refusal reads one plain line ("Too many new credentials from your network today; try again after 8:31 PM."); its code and HTTP status sit behind an (i), a 44 px tap that Tab reaches in the Trust picker. A node's own failure (InternalRpcError -32603 and the like) reads "<network> returned an error. Try again." In Candidate D the pinned action covers the panel down to its edge, and its shadow shows only while the panel's content scrolls under it.

## [0.9.7] - 2026-12-11

### Changed

- Trade: the Canton recipient autofill no longer names a wallet vendor. The button reads "Use Canton wallet" (was "Use Metatarz"), the install link reads "Get a Canton wallet" (same link), and the notes read "Unlock your wallet and try again.", "Select Canton MainNet in your wallet.", "Select a MainNet party in your wallet.", "Check your wallet and retry.", "Can’t reach your wallet. Paste your Canton party ID." and "Paste your Canton party ID."

### Fixed

- Trade (classic look): the token and network picker covers only the visible part of the frame when the host passes `@xochi/widget-lib`'s `viewport` option, as Candidate D's already does. On xochi.fi/trade at 390x550, opening the To token picker (which needs the page scrolled) put Close above the screen; Close, the search and the last token now stay on screen and the list scrolls inside the picker. Without the option the picker still covers the whole frame.

## [0.9.6] - 2026-12-11

### Fixed

- Trade: when a first-party host offers it, "Use Metatarz" asks the host to connect Metatarz on its own origin instead of reading the wallet inside the frame, where Metatarz treats the frame as a separate site. A failed attempt shows its reason and can be retried in place.

## [0.9.5] - 2026-12-11

### Fixed

- Candidate D (staging only): the token and network picker fits the visible part of the frame when the host passes `@xochi/widget-lib`'s `viewport` option, so its list scrolls inside a short viewport (390x550) instead of being clipped. Below 340 px of picker height the Popular chips hide; the tokens stay in the results. Arrow keys keep the active row in view.

## [0.9.4] - 2026-12-11

### Changed

- No WalletConnect telemetry. This changes production and classic wallet connection, not only staging: in every look the WalletConnect option is a different RainbowKit wallet and the official-modal link is gone. RainbowKit pairs a wallet whose id is `walletConnect` with a second connector for the official WalletConnect modal (`showQrModal: true`), and `@walletconnect/ethereum-provider` built a Reown AppKit 1.8.19 instance for it on page load: AppKit fetched `api.web3modal.org/appkit/v1/project-limits` on load and posted its `INITIALIZE` and `CONNECT_SUCCESS` events to `pulse.walletconnect.org/batch`, which it sends even with `features.analytics: false`. The generic WalletConnect option is now RainbowKit wallet `walletConnectQr` (`WALLETCONNECT_QR_WALLET_ID`), so that connector and AppKit are never created: desktop keeps RainbowKit's own QR code, the "Need the official WalletConnect modal?" link is gone, and on mobile the option opens the `wc:` pairing URI. The wagmi connector keeps id and type `walletConnect` with RainbowKit's `telemetryEnabled: false`. WalletConnect still reaches only its relay (`relay.walletconnect.org`) and Verify (`verify.walletconnect.org`).

### Fixed

- Candidate D (staging only). Classic and production render as in 0.9.3 except for three shared changes: the WalletConnect option under Changed, the `cuer` pin below, and the focus-trap fix below, which applies to every dialog that uses it.
  - Settlement opens on Stealth while the first capability load resolves, and falls back to Public only when live data says the served route cannot use Stealth (or Stealth settlement is off). A background capabilities refetch (the 300 s interval, window focus) no longer flips an unchosen Public back to Stealth and drops the quote.
  - The disconnected CTA opens Candidate D's own wallet picker: one row per wallet with the wallet's icon (WalletConnect-backed wallets such as MetaMask, Rainbow and Ledger are no longer merged into one `WalletConnect` row), Coinbase Wallet, MetaMask and WalletConnect recommended after any installed extension, the rest behind `More wallets`. Safe is listed only inside the Safe app and a bare injected wallet only with a provider. A WalletConnect wallet draws its pairing QR code on desktop and opens its deep link on mobile (with an `Open <wallet>` link), and Back or closing frees the rows. Tab stays inside the dialog: the shared focus trap (`useFocusTrap`) now counts a `summary` and skips controls in a closed `<details>`. The panel scrolls when it outgrows a short viewport.
  - Inactive top-level surfaces (Transfer, Buy, Cash out, Activity, Claims) mount on first selection and keep their state afterwards. They are statically imported, as before, so classic and production load and render exactly as in 0.9.3.
  - Popular shows at most four chips at every width, ranked by holdings, then tokens picked earlier in this page (memory only, never written to storage), then the current route. The full list keeps its holdings order.
  - The token search field keeps #396's single focus outline (Highlight in forced colors), with a 44 px frame, an aligned icon and 16 px input text.
- The desktop WalletConnect QR no longer unmounts the widget on a fresh install. RainbowKit 2.2.10 resolves `cuer` 0.0.3, which asks `qr` (`~0`, now 0.7) for a borderless code, and `qr` 0.6 and later throw `invalid border=0`. The README's overrides now pin `cuer` 0.0.4, which asks for a border of 1, as does this repo's root. `src/walletConnectOption.browser.test.tsx` holds the option in Chromium on the real relay: the desktop QR, and on iPhone and Pixel a `wc:` v2 pairing URI beside the deep-link wallets, with no request to a telemetry host.

## [0.9.3] - 2026-12-11

### Changed

- Candidate D Trust row, design review round (staging only; classic and production unchanged). The row has no box, and the trust states are not coloured: valid, checking and no proof differ by the stamp and the word, and only expiring is coloured, its clock and time left in the warning yellow (the picker's strip, signed marks, World ID's verified state and Renew lose their green and coral too; coral stays on the picker's main action). The row leads with the trust tier only as the server names it in its unlocks list (`Verified`), and only for the proof that list describes (a 0x04 on the deploy's default rules, while trust economics is live), else `Valid`; no provider count or names. The signers show as their official marks (Xochi's own ids as one), each a button named for its provider (`Human Passport, test signer`) with a 44 px tap area: its tip (hover, keyboard focus or a tap) is the provider's name, with `test signer` on a staging stand-in, and a click, Enter or Space opens the picker with that signer in view and focused; the `testnet` tag stays. Tips are one line: `Valid US rules attestation · 18 hours left` (no fee), `Reading your proof` (no network). The compact row counts in minutes below 1 h (`59m`, `<1m`) and in floored whole hours from 1 h (`1h`, `18h`), so it stays within three characters and never appears to increase as time runs down; tips and accessible names say the full time in words (`1 hour 12 minutes`), and the 2 h expiring threshold is unchanged. Every `24h` comes from one `ATTESTATION_TTL_HOURS`. Without a proof the saving is a rate, never dollars, shown only when the server names both the proven fee and this route's fee under the existing `savings.ts` rules, and only for an order paid on the chain the row reads (`Prove 0.15% fee` on the row; `Prove: 0.15% fee instead of 0.22% for 24h` as its tip and the picker's strip); with no fee named it reads `Prove: 2 providers check your wallet · lasts 24h`, replacing "lets 2-provider solvers fill your orders". `savings.ts` drops the dollar amount and its price lookup (`Saving.usd`, `OrderFee.inputUsd`, `formatUsd`, `savingShort`). At 440 px the row shows the tier, the time left, the marks and the tag; at 360 px and at 125 % zoom the marks give way to the tier, the time left and the tag. The Candidate D sweep now also audits the row in each state (`trustRows`), holds every Trust stamp's stroke to 3:1, and fails any hue (OKLCH chroma 0.03 or more) on the stamp or word of a row that is not expiring.

### Fixed

- World ID connect now holds the issuer's signed RP context to the configured RP id as well as its app, action and environment before IDKit starts. Candidate D also hides World ID from a third-party host wallet that is already refused for credential proofs, so that wallet cannot start the RP-context request.
- The Candidate D token and network search fields show one focus indicator, the search wrapper's rounded outline, instead of a second rectangular shadow on the input. In forced-colors mode the outline uses the system highlight colour.

## [0.9.2] - 2026-12-08

### Added

- Embedded swaps report `trade:signed` on the protocol v1 bridge once the final wallet authorization is accepted, before the first execute request. The event carries only the existing opaque `tradeRef`. `trade:submitted` still reports API acceptance.

### Changed

- Pin `@xochi/widget-lib` to `0.10.0` for the additive bridge event.

## [0.9.1] - 2026-12-08

0.9.0 was tagged (`widget-v0.9.0`) but never published: its release build needed `@xochi/sdk` `configProviders`, which no published SDK had yet. 0.9.1 is the first 0.9 release and carries everything below.

### Added

- `credentialProof.providerNames` may name a provider outside the deployment config, only an allowlisted one (`OUTSIDE_CONFIG_PROVIDER_IDS`: World ID's provider 4) and only as a catalog entry (`{ "4": { "catalog": "world-id", "testSigner": true } }`), which is on the Oracle but never in an address file: its 0x04 credentials show it as their signer (`settings.signers`), and it is never counted toward an M of N or listed among the picker's providers (`settings.providers`, the config providers). A name for a config provider the deployment does not register is still refused. The M-of-N counts, the 0x09 slot check and the receipt's signer names use `@xochi/sdk`'s `configProviders`.

- `npm run check:redistribution` treats `licenses/assets.json` as an explicit allowlist: every artwork, font or media file anywhere under `src` needs an entry (a directory's `SOURCES.md` exempts nothing), and every entry records the sha256 of the bytes it clears (`sha256s` per file for a pattern), so a replaced file fails. `src/assets/tokens/eurc.png`, which had no entry, is recorded as an owner exception (nominative use; rights-holder permission unverified). The Simple Icons rail SVGs get entries under the founder's recorded 2026-11-18 approval. The six official Monzo, Revolut and Wise wordmark PNGs, which passed only on the directory's SOURCES.md, are recorded as an owner exception (2026-12-08, nominative use; rights-holder permission unverified).
- `look: "candidate-d"` (a top-level setting) renders the widget in the Candidate D v2.1 look for staging review; `"classic"` is the default. Honoured only when `peerEnvironment` is `"staging"`; any other build renders classic, and any other value fails configuration. The look puts `data-look="candidate-d"` on `<html>` beside `data-theme` (dim, high contrast and light apply to either look), and every rule of its sheets (`styles/candidate-d/`) is scoped to it, so classic renders unchanged: without the attribute, every element's computed style (its `::before` and `::after` included) is the same with and without those sheets, on a classic shell and on the real Trade tree, in the dim, high contrast and light themes at 440, 360 and 288 px (`candidateDShell.browser.test.tsx`). First area, the shell: its tokens (t1..t4, wells, edge, hairline, coral and its hover, sky, the focus ring at 3:1, the 11 px floor) in `candidate-d/tokens.css`, which the credential section and Trust row now read; the section bar reads Swap / Ramp / Transfer / Claim / Activity (Ramp is Buy and Cash out, with those two as Ramp's own tablist when both are offered), with the chosen tab sitting on the frame, the same tablist keys, and every tab at least 44 px wide with a 44 px tall tap area, the chosen one included, at 440 and 360 px and at 125 % zoom; the shown panel is one framed card (up to 440 px, 10 px padding, 8 px radius) holding the swap or send card without its own frame; the swap card's main action is coral, 44 px tall, and a well when busy or disabled. The embed contract is unchanged: `initialTab`, `tabs`, `initialMode` and navigation events keep their ids.
- The credential section in the Candidate D look (`look: "candidate-d"`, which replaces the unreleased `credentialProof.panelStyle`; that key now fails configuration): Raxol t1..t4 text levels, inset wells, coral full-width action, sky links, "What this reveals" open in the confirm step, the artboard's shared `data-tip` tooltip in place of `title`, and an (i) note on each proof segment, for staging review. Honoured only when `peerEnvironment` is `"staging"`; any other build renders `"classic"`, the default. Copy and the flow are unchanged.
- Candidate D Trust row (`look: "candidate-d"`, staging only): the From wallet's ERC-8262 proof as a compact button right of the order type in the Swap panel (stamp, `Trust:`, `Proven`, the official marks of the providers that signed with one `testnet` tag for stand-ins, the time left while under 2 h, or `Prove`), read across every offered proof type and jurisdiction on the wallet's chain, ticking between reads and showing `reading` until the first read and after a failed or stale read. It opens a sub-page (a focus-trapped dialog) with the proof choice, rules, a network menu when the wallet's chain is not offered, the providers, the receipt and Prove or Renew, and replaces the Activity credential section in that look. A tier and fee show only as the server names them in its unlocks list. `providerNames` entries may name a catalog provider (`{ "catalog": "zkpassport", "testSigner": true }`; `testSigner` is required while only testnets are allowed, and a plain name may not pass for a catalog one). Official provider marks are vendored under the owner's recorded exception (`licenses/assets.json`).
- Candidate D Trust row, second round (staging only): the row names the policy tier the held proof meets, the floor solvers declare they fill: `2+ attestors` for a 0x09 with M >= 2 and at least two distinct signers (Xochi counted once, whether as Xochi History, two ids, or a plain name starting "Xochi"), else `1 attestor`, and `reading` until the record is read; the tooltip says `3 signed, 2 required`. A fee tier and fee move into the tooltip, still only as the server names it. Without a proof it shows what proving would save on the order on screen (`Prove to save $3.18`, the Prove button `Prove · save $3.18 on this swap`, `0.22% to 0.15% on every swap for 24h`): only from the server's own fee breakdown, only for a quote at the stable rate the named fee is for, only while that quote is on screen, current and on a chain the row reads, at a live price only, and never under one basis point; with no fee named it says what the policy tier lets happen instead. A held proof reads `covers your orders for 18h` and is never credited with a saving. At 300 px and narrower (a 360 px widget's swap card, or one zoomed to 125 %) the row shows the first mark and a count and moves the testnet tag into the tooltip; in the narrowest settlement column the tag tightens and the word can take an ellipsis, while the key stays. The rules choice is a radio group (arrows, Home and End) with a region mark (EU, US and Singapore flags, vendored from Wikimedia Commons) beside the code, named in full (`US rules (BSA)`) in its tip and accessible name, and the same mark shows in the receipt's Rules row and the row tooltip. Under "Not connectable yet" the picker lists Humanity Protocol and Self (and World ID where the deploy does not already list it) as plain items. Humanity Protocol and Self join the catalog with their official marks under the owner's exception; staging's test signers 1 to 3 map to Human Passport, ZKPassport and World ID. Third round (compactness): the row word reads `2 providers` or `1 provider` (wording only; the tier logic is unchanged) and its tooltip is two lines (`2 providers · 18h left · 0.15% fee`, then `Human Passport, ZKPassport (test) · US rules`), while the accessible name and the receipt keep `2 signed, 2 required`; the picker's strip is one line (`2 providers · covers orders 18h`) over its bar; the receipt shows Unlocks, Proven, By and Record, with Policy, Rules, Network, Public and Private behind "what it reveals"; "More providers soon: Humanity Protocol, Self" is one plain line shown only without a proof; the Prove button has one footnote (`0.15% instead of 0.22% for 24h · one public record on Base Sepolia`); provider rows stay on one line with a small `test signer` tag.
- The receipt's Public row names the jurisdiction (`rules`), which is public on chain, calls M the `signer count`, and wraps rather than cut a field (classic look included).
- `npm test -w @xochi/widget` builds any workspace dependency whose `dist/` is missing first (`scripts/ensure-deps-built.mjs`), so it runs from a clean clone.
- Candidate D on the other tabs (`look: "candidate-d"`, staging only; D9: tokens only, no new layouts; classic unchanged): Ramp (Buy and Cash out), Transfer, Claim, Activity, the swap receipt and flow modal, and toasts paint in the look's text levels, wells, hairlines, radii and link colour by pointing the classic theme variables at its tokens inside those surfaces; each surface's main action is the coral 44 px action; the flow modal and toasts take the look's frame. The 11 px type floor holds there (every classic rule under 11 px is lifted), and the claim panel's small actions grow to 44 px.
- Candidate D recipient, wallet and fee (`look: "candidate-d"`, staging only; classic unchanged): the To card's recipient is a menu offering what classic's recipient sheet offers (Public: Enter name or address, Use From address; Stealth: Generate new stealth address, Enter stealth-meta-address; Shielded: Enter zk.money @tag) opening a focus-trapped "Recipient · To" sub-page with Cancel and Done and, for zk.money, the QR scan. The From card's wallet opens a wallet sheet (D6: the address with Copy, or selected to copy by hand; its ENS name where wagmi resolves one; the network, switched from a list in the sheet when unsupported; the balance) and Disconnect asks first, Cancel focused; the top-row account chip gives way to it while Swap is shown. The quote reads as rows: Swap Fee (incl. network), opening onto only the layers the quote serves (D7), Spread and Total vs market, Exchange Rate, Market with its DeFi Llama link, Route, Payment, the gap below market at rest (with a warning icon when graded), the stable-pair guidance, and "Settled as quoted or fully refunded". The token picker's search placeholder ("Symbol, name or address") fits at 288 px. A zk.money link of the form `zk.money/@tag` (as a scanned QR carries) now reads as that @tag wherever a recipient is entered, Send included.
- Candidate D token picker (`look: "candidate-d"`, staging only; classic keeps its token modal): a focus-trapped sub-page, "Select Token · From/To" with Back, Popular chips, a search over symbol, name or contract address, and one row per symbol with its networks' badges (the chosen and held networks first) and the wallet's balance, held tokens first as in classic, with one line when balances are loading or unavailable; a symbol on several networks asks which in a network step ("Select Network", search by name or chain ID), which also opens directly to change only the network (a fixed token, zk.money). Canton comes first on the receive side with its receive-only line. The rows are a listbox (arrows, Home, End; ArrowDown from the search; the chosen row is the tab stop), focus can't leave the picker, only what the capabilities serve is listed, and a row the pair can't take says why and can't be picked. "Transfer possible" moves from the swap card into the receive picker, on the send token's own network. Every target is 44 px at 440, 360 and 288 px, and the chosen row's second line is t2 so it reads 4.5:1 on its lit fill.
- Candidate D swap card (`look: "candidate-d"`, staging only; classic markup unchanged): Public / Stealth / Shielded as one radio group (arrow keys, Home, End; Shielded is the zk.money route), the order line saying Market with no Limit, From and To cards (the wallet with Disconnect or Connect, a token button with the chain's badge naming token and network, Balance with All), inline notes with an icon and words (Outside limits, Exceeds balance, New quote in Ns; the first two announced in the existing live region), Max on To after a quote over the route's maximum is declined (the served cap only, in place of classic's retry button), and the swap button as a ring between the cards. Every control takes a 44 px tap at 440, 360 and 288 px. The light theme's link colour in this look is darker (`#22617f`) so it reads 4.5:1 in a well and on a hovered fill there.
- World ID as a connectable provider in the Candidate D Trust picker (staging only): where a chain sets `credentialProof.worldId { appId, rpId, action, environment, issuerUrl }` (validated with zod; any other build drops it) and `providerNames` maps its outside-config provider (4 on staging, through `settings.signers`) to `{ "catalog": "world-id" }` without `testSigner` (a config provider in that form is refused), World ID leaves "More providers soon" for a row with Connect. Connect first says the record publicly shows the wallet belongs to a verified human, then fetches a signed RP context from the chain's World ID issuer, runs IDKit 4.x (`@worldcoin/idkit-core` 4.6.0, loaded on first use; `orbLegacy` with the wallet as signal; QR code and link), posts the wallet-signed World ID credential request with the IDKit result, and hands the issued credential to the picker's prove and confirm step. States: connecting, verifying, verified, failed (retry), already used (`WORLD_ID_ALREADY_USED`, explained, no retry) and World unavailable (`WORLD_ID_UNAVAILABLE`, retry after `Retry-After`); a wallet switch resets it, and focus moves with each state. World ID's provider reads "Human verified by World ID; credential signed by Xochi's issuer" (plus "(staging, simulator)" on World's staging environment) and "World ID (signed by Xochi issuer)" on receipts and the confirm step, with the World mark; like any outside-config provider it is never in the screening list or 0x09's provider count, it shows as the signer of its own records, and those records renew from World ID's issuer. The World ID wire format (paths, RP context, IDKit result, the holder's message and the `WORLD_ID_*` refusal codes) now lives in `src/credential/request.ts`, which `packages/issuer` imports. IDKit is an optional peer (`@worldcoin/idkit-core` 4.6.0) imported only by the new `@xochi/widget/world-id` entry: a host turns World ID on by installing it and passing `worldIdLauncher: launchIdkit` to `configureWidget` (README "World ID"); without it World ID stays "More providers soon", and a consumer that never installs IDKit builds without it. While a World ID session runs, the picker's own Prove and Renew wait, and an approval that finds the flow busy says "Another proof is running."; a proof is never signed or sent once the wallet changed or for another wallet's signal; the already-used state has a Close button; the RP context's lifetime is counted on the device clock from its fetch, so clock skew never fails it. Issuer refusals lock proving per issuer origin as well as wallet and chain, so a World ID issuer refusal never locks the deploy issuer's Prove, or the other way round.
- Candidate D hardening sweep (`look: "candidate-d"`, staging only): every page and sub-page of the look, as the real components render it (the whole widget per tab, from Swap with a quote and its token picker to Transfer's send quote, Claim, Activity with twelve rows and one expanded, and the Trust picker without a proof, with one and with World ID connectable; with the swap card, picker, sheet and other-tab fixtures, 44 pages), at 440 and 360 px and a 360 px widget at 125 % (288 CSS px), in the dim, light and dark (high contrast) themes, is held to one bar in Chromium (`candidateDSweep.browser.test.tsx`): nothing scrolls sideways, no text under 11 px, nothing uppercase (the Trust picker's section labels now read in sentence case, untracked), every control takes the hit along 44 px through its centre both ways, and every text, field value (typed or served) and placeholder reads 4.5:1 (3:1 when large) on its composited background; Cash out with its payout rails, Swap with the Stealth destination guidance and a wallet on an unsupported network are among the pages. The behaviour suites that render the look's markup (Transfer and its Cash out rails, the swap card's settlement, leg, quote, receipt and balance behaviour, the zk.money tag (every quote carries recipient_tag, never recipient_address), the Stealth destination guidance, frame layouts and page hierarchy: `LOOK_SUITES` in `vitest.config.ts`) now run in both looks under `npm test`, asking `src/test/look.ts` for the look's names; the run fails a listed suite that never renders the look's markup, and names the few that keep one markup in both looks. README "Look: Candidate D (staging only)": how a host turns the look on, the staging-only gate, the bar it is held to, and that World ID still needs `worldIdLauncher`.

### Changed

- Depend on `@xochi/sdk` 0.10.0 (`configProviders`; a 0x07 / 0x09 signer must be a provider in the deployment config).
- `@xochi/sdk` 0.9.0: the credential flow reads the `erc8262-testnet-v4` deployments (Oracle `0x8d4C0fE05503Fb2e693bC315fe617BB675A10557` on Base Sepolia and Ethereum Sepolia) instead of v2.
- Toolchain: `@aztec/bb.js` 4.0.0-nightly.20260120 is replaced by `@aztec-foundation/bb.js` 6.0.0 (the package was renamed). Its browser build still loads the wasm from a `data:` URL, so the CSP note in the README stands.
- The credential receipt's on-chain fallback asks for the Oracle's `ComplianceVerified` log under either topic0, the post-ERC-8262#54 event (with `proofType`, through `@xochi/sdk`'s `ORACLE_ABI`) or the pre-#54 one the v2 deployments emit, in one `eth_getLogs`: holder, jurisdiction and proof hash are indexed the same in both, and only the transaction hash is read.
- Candidate D's Swap (staging only) asks to connect once while no wallet is connected: the From card's wallet slot is empty until a wallet connects, so the coral main action is the page's one Connect wallet (it was also a second ask beside From). Classic is unchanged.

### Fixed

- Candidate D (staging only), found by the sweep: the account chip above the section bar was 9.6 px type in a 27 px button and, in light, 3.9:1; it is 11 px in a 44 px box in the look's link colour. The swap card's amount field, the picker's search field and the recipient sheet's field take a 44 px tap (they were 24, 16 and 42 px), as do the Trust picker's proof and rules choices (40 px). The quote rows' Swap Fee toggle keeps its whole 44 px (the next row took its last 6 px). Activity's amount arrow (2.6:1), the privacy panel's Unavailable chip (4.4:1) and the receipt's payout in light (4.0:1) read 4.5:1.
- Candidate D's picker, opened from Transfer's Pay from, marks and focuses the current network (it marked none without a token to name it).
- Candidate D's recipient menu offers "Use my wallet" while no wallet is connected and a recipient is set, so a chosen recipient (a name, an address, a zk.money tag left by a destination change) can always be cleared, as classic's "Use my wallet" can; connected, it stays "Use From address".
- Candidate D's Ramp: the payout and amount forms (Cash out and Buy) start 10 px lower, so Cash out's Max no longer sits under the disclosures (i)'s 44 px tap.
- Candidate D's Trust picker section labels ("Proof", "Screening providers", "Connect a provider") read in sentence case, untracked: nothing in the look is uppercase, with no exceptions.
- Candidate D's Activity draws each swap's route as the chains' logos with an arrow between, in place of capital codes ("BASE → ARB"): the full names ("Base → Arbitrum") show on hovering the route, tapping it (which does not open the row) or focusing the row by keyboard, and the row's accessible name carries "Base to Arbitrum". Each logo has a 1 px ring that reads 3:1 on the card in every theme, and the route's tap area is 44 px tall. The expanded status names the chain in full ("Settling on Arbitrum", "View receipt on Arbitrum"). Classic's Activity is unchanged.
- The look's shared tooltip keeps a tip that a touch tap showed: the tap's own pointerleave no longer hides it at once (the Trust picker's tap tips included). A tap anywhere outside the tip's section hides it, even one that moves no focus (iOS Safari).
- Candidate D's recipient menu checks no choice while no wallet is connected and nothing is entered; the first choice is its tab stop.

## [0.8.5] - 2026-12-07

### Fixed

- The 0x04 flow no longer fails with "root is not live on the Oracle" when the RPC routes the read to a node that lags the issuer's publish (seen on ethereum-sepolia-rpc.publicnode.com). The root is read up to 5 times over 10 s (`ROOT_READ_BACK_DELAYS_MS`), each retry logged with the chain id and root; the message is unchanged when every read says the root is not live.

## [0.8.4] - 2026-12-07

### Added

- `credentialProof.chains`: offer Base Sepolia and Ethereum Sepolia together, each with its own RPC and issuer (the first is the default). The header's chain chip becomes a menu, styled as the jurisdiction's; a switch starts that chain's flow afresh. Its options keep `testnet` (`Base Sepolia testnet`). An issuer refusal and its retry lock stay with the wallet and chain across switches. The single-chain fields still work.

### Changed

- `providerNames` is keyed by chain id, then provider id (`{ "84532": { "1": "Xochi test issuer" } }`), so a chain whose provider ids differ never shows another chain's names; a name for a provider the chain's deployment does not register fails configuration. The flat form is refused.
- `providerNames` now also names the provider in the confirm step (`Xochi test issuer #1`), the cancelled or expired note, and each 0x09 signer (`Xochi test issuer, Test signer B (2 of 3)`); an unnamed id stays `Provider N`.
- Renew is the section's button whenever the proof is valid (secondary until the two-hour window, then primary), not a link inside the card. It runs the same confirm step, which then reads `Renews: a new public, permanent record on <chain>; the old one stays.`

## [0.8.3] - 2026-12-07

### Fixed

- The credential section fills the widget panel again. 0.8.2 made it an inline-size container, so the panel's centring flex column shrank it to 26 px and its text wrapped word by word; it now stretches to the panel width (`npm run test:browser` checks this at 440 and 360 px).

## [0.8.2] - 2026-12-07

### Changed

- The credential receipt reads the recording transaction from the chain when this browser kept none: the block whose timestamp is the attestation's is found back from the head (never genesis, which public nodes prune), the Oracle's `ComplianceVerified` log (holder, jurisdiction and proof hash indexed) is read in one 50-block window around it (under public RPCs' `eth_getLogs` caps), and the hash it names is held to the live attestation as before. A valid proof on a new device shows its provider, type, root and tx instead of `unknown` / "tx not on this device".
- Credential section layout: the header reads `Credential` with the chain as a right-aligned chip (`Base Sepolia testnet`, `Base Sepolia` at 360 px); the proof choice is a segmented control with fixed labels (`Credential`, `Compliance 2 of 3`, M the highest floor among the offered jurisdictions; `Compliance 2/3` at 360 px) and the jurisdiction as a chip menu, and the chosen jurisdiction's own M of N moves into the card. Under the receipt, one line (`Oracle record: wallet and provider public, credential private.`) opens the card; the tag row is gone.
- Type floor 11 px for body and 10 px for labels, nothing uppercase; one radius scale (8 px section, 4 px inside), the global focus ring, and success, warning and error tones darkened in the light theme to clear 4.5:1.
- The receipt line cuts the provider before the claim and never the time left; the card's Expires row keeps the time left first (`23h 59m left`) and drops the year; the On row stays one line; `[->]`, `[v]`, `[retry]` and `[renew]` become a chevron and plain links (the `[ok]`, `[!]`, `[x]` state marks stay).
- The confirm step: headline `Publishes a public, permanent record on ...`, four reveal lines (public, private, the jurisdiction and 24 h, permanence and gas; for 0x09 the third states the claim, `Risk under the US threshold, signed by 2 of 3`), one full-width Send proof with `Not now · send by HH:MM` under it; the card closes while confirming, and the receipt line keeps the chain state. `Proved in N s` is dropped once the receipt reads `[ok]`, and the action keeps its label while busy (the receipt line says the phase).
- Issuer refusals: a wait is yellow, names the retry time (with the date when it is not today) in the sentence and in the disabled action (`Prove credential after 5:03 AM`), which stays at full opacity; only a refusal no retry can fix is red, and it hides the action. The support line, at 11 px, maps the code to a short label (`Rate limit · RATE_LIMITED_HOLDER · HTTP 429`). Segments and the jurisdiction menu are 44 px tall on touch, the small text actions get 44 px hit areas on touch and at 360 px (Not now sits far enough under Send proof that its strip never takes a tap meant for it; `npm run test:browser` checks this in Chromium), and visible labels are the accessible names.

## [0.8.1] - 2026-12-07

### Changed

- Clarify wallet and swap progress during confirmation, settlement, and in Activity.
- Start fill timing from confirmed payment progress and carry it into the swap result and Activity.

### Fixed

- Route Peer Cash out account registration to the configured curator and show a setup requirement for recognized provider refusals without exposing account details.
- Show payout apps in one list, keep the account draft when registration fails, and explain when setup still needs to be completed in Peer.

## [0.8.0] - 2026-12-07

### Added

- Send and the swap recipient accept any ENS name, not only `.eth`: DNS-imported names such as `*.fkey.id`, `*.com` and other TLDs resolve through the ENS Universal Resolver with CCIP-read. `.wei` and `.gwei` still go to their own registries. `ResolveResult` drops the `unsupported` status.
- An expired `.wei` or `.gwei` name (or one under an expired parent) reports `{ status: "expired" }` instead of not found. The registries already stop resolving at expiry, so no stale address was ever returned.

### Changed

- The credential section's prove button names the chosen proof: `Prove compliance (2 of 3)` for 0x09 (M the jurisdiction's floor, N the deployment's providers), `Prove credential` for 0x04, and `Prove ... again` after a revoked or invalid proof; the status lines say "compliance proof" for 0x09. It read `Prove credential` for both.
- Depend on `@xochi/sdk` `0.8.0`. Credential proofs default to its `erc8262-testnet-v2` deployment (Oracle `0x88CC9cd6C5df1E83f1629052d4E6610E9A4D4a18`, schema 2), and a schema-2 deployment's `providerSetHashes` are read as `{ hash, label }`.
- A name answered through a CCIP-read gateway (Fluidkey, Cloaked, basenames, DNS names) is resolved once, for the payment chain's coin type, and marked `gatewayAddress`. It skips the second coin-type lookup and the network-mismatch comparison, since a gateway can mint a new address per query and two answers never agree. It gets Stealth only when that one address has its own ERC-6538 entry (a registry error is unavailable); otherwise it is Public, without the stealth invite. Recent keeps the name without its address.
- Sending Stealth funds to a gateway name resolves it once, at review, and confirm sends to that reviewed address; a name answered on chain is still resolved again at confirm and refused if it changed. A failed resolution is refused either way.
- `resolveRecipient` takes the payment chain as an optional fourth argument and returns `networkMismatch` itself; Send no longer resolves the name a second time.
- Read the ERC-6538 registry on every lookup chain in parallel under one 5 s deadline (`LOOKUP_DEADLINE_MS`), keeping the priority order (Ethereum, Base, then the rest; the highest-priority valid entry wins). An error or timeout on a chain ahead of the answering one now makes Send's recipient lookup unavailable instead of falling through to the lower chain, as Receive's registration read already did. The reverse name for a pasted address runs alongside under the same bound. With mocked 80 ms clients an unregistered `.eth` name takes 2 round trips instead of 8, and a stalled chain ends at the deadline instead of holding the lookup.
- Compute the `.wei` and `.gwei` token id locally (ENS namehash) instead of calling `computeId` on chain.
- Receive shows "Stealth payments go to another wallet" instead of "Wallet lookup uses different keys · {chain}" when the entry senders resolve carries other keys than this wallet's, and "Switch to {chain}" instead of "Switch to {chain} to update wallet lookup." when only that chain can replace it.
- `isRegistered` (from `useStealth`) is true only when the connected chain's registry entry carries this wallet's keys, not for any entry.

### Removed

- Stop fetching the ENS avatar during recipient lookup, and drop `ResolvedRecipient.avatarUrl`; nothing rendered it, and it sent the sender's browser to a host the name owner chooses.

## [0.7.0] - 2026-12-06

### Added

- Compliance proof (0x09, `COMPLIANCE_MULTI_SIGNED`) behind `credentialProof.proofTypes: [4, 9]`: a compact proof choice (`Credential`, the default, or `Compliance (2 of 3 providers)` for US) and an optional jurisdiction choice (`jurisdictionIds`). The widget signs a compliance-signals request (`POST /compliance-signals`), checks each provider's slot against the deployment's registered keys and the jurisdiction's floor on M, proves in the browser, confirms with the providers that signed in "What this reveals", and shows them on the receipt (`BY Providers 1, 2 (2 of 3)`). New issuer refusal code `PROVIDER_UNAVAILABLE`.

### Changed

- Depend on `@xochi/sdk` `0.7.0`: its published address files name providers 1, 2 and 3's hosted signer keys, so the 0x04 and 0x09 flows accept the keys the Oracle registers today.

## [0.6.10] - 2026-12-06

### Added

- Credential proof: an oracle receipt in the section header replaces the one-line status. Collapsed, one monospace line with the state (`[ok]`, `[..] proving` with live seconds, `[!]` expires soon, `[x]` expired / withdrawn / invalidated, `[ ] No credential proof`), announced once per change by a polite live region; expanded, a compact card (one line per row) with the type (honest about test credentials), the provider (`credentialProof.providerNames`, else `Provider <id>`) and root, Oracle and tx explorer links, the public / private split, expiry with a thin bar, and what the proof unlocks (optional `erc8262.unlocks` on the capabilities envelope, else "nothing yet"). Provider, type and root are decoded from the recording transaction, whose hash is kept in `localStorage` only (saved as soon as it is sent, updated to a sped-up replacement, other wallets' entries dropped) and used only while it matches the live attestation's `publicInputsHash`; an RPC failure reading it shows a retry.
- `submitCredential` takes `onSent` (called with the hash before the receipt wait and on a replacement), returns `receipt.transactionHash`, and throws `CredentialTxPendingError` with the last hash when the wait times out (`SUBMIT_RECEIPT_TIMEOUT_MS`, 180 s).

### Changed

- Credential proof: Renew is available any time while the proof is valid (inside the receipt card), not only within two hours of expiry.

## [0.6.9] - 2026-12-06

### Added

- Credential proof: an explicit confirm step before the 0x04 transaction. One line says the proof creates a public, permanent record on the chain; "What this reveals" lists the wallet address, provider and credential type, the jurisdiction slot (a label, no rules checked), the proof time and 24 h validity, the credential root's link to the provider's publication, that no documents or trades are shared, that the record cannot be deleted and that declining keeps Standard access. Not now sends nothing. The confirm shows a "Send by" time and expires 40 minutes after the proof time, with a chain-time re-check on Send proof, so a stale proof is never sent. The section is tagged `<chain> testnet` (viem's `testnet`) and, once the issuer returns a credential with the test attribute (`TEST_CREDENTIAL_ATTRIBUTE`, ASCII `XOCHI_TEST`), `Test credential`.
- Credential issuer refusals carry a stable code (refusal body version 1 in `src/credential/request.ts`: `{ version, code, message, retryAfterSeconds?, error }`). The credential section shows one short sentence per code with the retry time from `Retry-After` (a clock time rounded up to the next minute), keeps the code in a small support line, and disables the prove action until the retry time; the refusal and the lock clear when the wallet address changes. Issuers older than version 1 (`{ "error" }`) are read by their known reasons, else by HTTP status.

## [0.6.8] - 2026-12-05

### Added

- ERC-8262 credential proof (0x04) behind `credentialProof.live` (off unless exactly `true`): the widget's own wallet gets a credential from the configured issuer, proves it in the browser with bb.js and submits it to the Oracle of the deployment for Base Sepolia (84532) or Ethereum Sepolia (11155111); the Activity tab shows the attestation's 24 h expiry and offers Renew. Host-relayed wallets are refused, as for Stealth. The signed credential request names the issuer's origin, chain, Oracle, holder, a single-use nonce and the chain time; `rpcUrl` and `issuerUrl` must be https (http only for localhost). The section tells a revoked attestation from an expired one, and keeps a failed status refresh on screen with a retry. README "Hosting the credential proof" lists the CSP needs (including `connect-src data:` for the bb.js wasm and bb.js's CRS download from `crs.aztec.network`) and what COOP/COEP takes in an embedded frame.

### Changed

- Depend on `@xochi/sdk` `0.6.0` (prover loaded lazily, only while the credential proof is live).

## [0.6.7] - 2026-12-04

### Fixed

- Explain route liquidity refusals and show an approximate amount when the API supplies a verified public bucket.
- Restore wallet signing and payment-address recovery for Canton Metatarz recipients in Trade.
- Report one identifier-free diagnostic per failed swap quote attempt through the opt-in host bridge.

### Changed

- Pin `@xochi/client` to `0.4.1`.

## [0.6.6] - 2026-12-04

### Fixed

- Show the overall Peer Buy lookup status when no alternative payment app is selectable, and preserve the selected app and amount when retrying.
- Route Buyer TEE capture and fulfillment to the attestor for the configured Peer environment.

## [0.6.5] - 2026-12-03

### Added

- Show Send and Receive together and synchronize navigation with supported hosts and standalone browser history.

### Fixed

- Restore the previous receive route when leaving Shielded.

### Changed

- Pin `@xochi/widget-lib` 0.9.0.

## [0.6.4] - 2026-12-03

### Fixed

- Give the Peer extension time to initialize in standalone Buy and let users recheck extension availability.
- When the extension is unavailable in embedded Buy, open standalone Buy in the same tab with the amount, currency, and payment app prefilled. The destination requires a wallet connection and a fresh quote. Submitted purchases stay in the current widget for recovery.

## [0.6.3] - 2026-12-02

### Fixed

- Copy the canonical production Stealth Receive invite URL from the widget.

### Changed

- Pin `@xochi/widget-lib` 0.8.2.

## [0.6.2] - 2026-12-02

### Changed

- Cash out uses the connected wallet’s USDC on Base. Where host settings allow, **Swap to USDC on Base** opens standard Swap in the same frame with Base USDC as the destination.

### Fixed

- Resume pending Peer cash-outs after reload, reconcile uncertain deposits, and withdraw unmatched USDC with a separate wallet approval.

## [0.6.1] - 2026-12-02

### Added

- Report swap start and the first usable quote through the widget bridge. The same in-frame reference connects quote refreshes, accepted execution, and settlement. The host manages analytics consent and delivery.

### Changed

- Pin `@xochi/widget-lib` 0.8.1. Emit swap submission only after confirmed API acceptance.

### Fixed

- Keep Peer Buy recovery in the current widget, distinguish no offers, quote errors and extension setup, and report confirmed pre-wallet failures without creating a resumable purchase.

## [0.6.0] - 2026-11-30

### Added

- Coded failure reports for a first-party host that asks (`@xochi/widget-lib` 0.8.0 `diag:failure`, `failureEvents: true`). Reported: swap and deposit failures by the SDK's failure kind and the step they happened in, sign refusals, Buy and Cash out dead ends (no offer, setup required, a blocked or unresumable purchase, the host gate) and failures (ramp recovery codes, declined, expired or changed estimates, wrong wallet or chain), Send failures (declined, reverted, in doubt), stealth claim refusals (one report per Claim all) and refused switches to Base. Each report carries only a closed-vocabulary code, the step, the chain and, on swaps and deposits, one of five USD ranges, never an id, address, amount or message. Codes whose outcome is public on-chain (reverted, refunded, in doubt, ...) carry no chain and no range. A view reports once per mount; a ramp recovery code once per operation per page.

### Changed

- Buy and Cash out keep an order on this device only once it is submitted: a Buy summary from the wallet approval on, a cash-out record from its deposit step on, and the Peer operation record from the same point (until then it lives in memory and goes with the view). Records an earlier version stored for orders that were never submitted are removed on load. A record this version cannot read is kept as it is, an unreadable list is copied aside before it is replaced, and the 50-row cap never drops an order that is still open.
- The Peer quote leads with "You pay" / "You get" / "Rate" on Buy and "You send" / "You get" / "Rate" on Cash out. Amounts are exact, with every provider decimal; only the rate (fiat per USDC, from the exact quote) is rounded. The Buy fee, in USDC, moves under (i). The payment step names the amount: "Pay exactly <amount> to <recipient>".
- Depend on `@xochi/widget-lib` 0.8.0.

### Fixed

- Buy no longer hides every payment app behind "Finish the purchase above first" for a purchase that was never submitted. Only this wallet's submitted, unfinished purchase holds new ones back.

## [0.5.1] - 2026-11-30

### Added

- Token picker rows show each token's short contract address (`0x1234…abcd`; base58 on Tron) beside its symbol, with an (i) menu: "Copy address" copies the full checksummed address ("Copied" confirms it), "View details" opens the token on its chain's explorer in a new tab. Native assets and Canton show no address. Network rows get the same menu ("Copy chain ID", "View details" on the chain's explorer); the phone pills and the compact grid leave it out. Explorer URLs come from `@xochi/client`'s explorer config. The menu is keyboard operable: arrows move, Escape closes it without closing the picker.
- Favorite tokens: a row of one-tap chips above "All tokens" (after "Your tokens" when connected) for the supported stablecoins the shown chains list: USDC, USDT, DAI, EURC, ZCHF, USDG. Each chip carries its chain badge and picks token and chain together, preferring the current token's chain. Curated, not editable; hidden while searching.

### Fixed

- The Gnosis native asset (reported as `XDAI` by the wallet) showed a letter placeholder instead of the Gnosis mark in Activity's balance chips and wherever else a token icon renders.

## [0.5.0] - 2026-11-30

### Added

- With a wallet connected, the token picker opens on "Your tokens": every held, pickable token across the offered chains, with its chain, balance and live-priced USD value, highest value first. A tap picks token and chain together and returns focus to the amount; on the pay side, a row's Max also fills the balance. Max shows on the hovered or keyboard-focused row, and on touch on the current token's row. The chain list puts held tokens first by value (the rest keep their order) and states each held balance inline. Balances and prices are the swap form's existing reads, so the picker makes no request of its own; a pending or failed read shows skeleton rows or "Balances unavailable." and never blocks a pick. Disconnected, the picker is unchanged.

### Changed

- The token picker's network column drops its own search (its placeholder was clipped on desktop); "All" leads the column, and token search stays on the right. When the network rows would scroll the column, they become a compact logo-and-name grid. The network picker keeps its search.
- The public MainNet Scan receipt check moved from Send to a Canton order's status, offered once the delivery is reported and still behind the `metatarz` setting. Same check, same copy. No new copy.
- Send's Pay from and Asset controls open the shared token and network modal with chain and token logos, replacing the native selects. Same options, order and behavior. No new copy.

### Removed

- Send shows only its form: the Metatarz connection row (and its read-only ledger check) and the Public MainNet receipt panel no longer render above it, under any `metatarz` setting. Trade's Canton recipient autofill from Metatarz is unchanged.

## [0.4.0] - 2026-11-30

### Added

- With Canton recipient sharing enabled, a first-party host can fill the verified Metatarz MainNet party for the advertised public Base USDC to Canton Coin route. The frame negotiates support in the provider handshake, keeps manual recipient entries, and rechecks host recipient authority after the final signature before submitting the trade.

### Changed

- Depend on `@xochi/widget-lib` 0.7.0 for Canton recipient negotiation, revocation, and verification.

## [0.3.0] - 2026-11-30

### Added

- Deployment setting `stealthPayout` (`"simple_account"` when unset), mirroring Riddler's `XOCHI_STEALTH_PAYOUT`. Unset or `"simple_account"` behaves exactly as before: only legacy Xochi payments to the counterfactual SimpleAccount are found and claimed. `"eip7702"` also finds standard ERC-5564 scheme-1 payments to `address(P')` with 57-byte metadata (from any standard wallet, and from Riddler once its payout flips), matched purely before the factory `getAddress` fallback. The swept filter reads the balance at the matched address, under that scheme's metadata layout, with `eth_getBalance` for native ETH. These payments are claimed by verifying the served EIP-7702 UserOp (`verifyEip7702ClaimUserOp`, delegate pinned to `TRUSTED_7702_DELEGATES`) and, on the first claim, signing the authorization with the stealth key and submitting it as `authorization` beside the signature. Set it only together with Riddler's flag. No new copy.

### Changed

- Depend on `@xochi/signer` 0.10.0 and `@xochi/client` 0.4.0, which add the `address(P')` scan and EIP-7702 claim exports behind `stealthPayout`.
- A failed counterfactual derivation (RPC error, untrusted factory) no longer stops a chain's scan: the remaining announcements are still checked, the matched payments are kept, and the chain still reports the same error.
- Peer Buy shows a live quote before any setup, on desktop and mobile web. The Peer extension (install, connect, update) or "Buy on desktop" on mobile web is asked for only at checkout.
- Shorten the Peer Buy and Cash out copy: statuses, notes, buttons and labels, a few words each. Disclosures keep their facts in shorter form; a chain is named only where the wallet must switch to it.
- Compact the Peer Buy quote and the Cash out review: one pay/receive row, one meta line (app, fees, expiry, wallet), the flow steps in view above consent, consent beside a **Terms** toggle that expands the full disclosures, and the secondary and confirm actions on one row. At 390 px the Buy quote goes from 949 to 318 px and the Cash out review from 1040 to 509 px. A desktop browser without the Peer extension now says "Use Chrome or Brave"; mobile web keeps "Buy on desktop".
- "Your name is tied to this wallet" sits behind an (i) at the top of Buy and Cash out (with the full facts) and in the corner of each quote card; an (i) opens a small panel on click or tap, closes on Escape (focus returns to it) or an outside press. The full facts also stay under **Terms**; Cash out's Terms add "Your own account only." The optional Stealth route after Buy puts "Stealth starts after this buy" behind an (i) beside Settlement. Cash out warns "Links your stealth payment to you" above Confirm when this browser claimed a Xochi Stealth payment to the connected wallet in the last 90 days. The claim is remembered as a salted hash of the destination and the claim day under `xochi_stealth_claim_marks` (no stealth address, amount, transaction or chain); without storage it falls back to this session only, and no network read is made.
- Skip the `eth_getCode` check before each ERC-6538 registry read; the canonical registry is deployed on every chain the lookup reads.

### Removed

- Stop reading the ENS `stealth-meta-address[1]` text record as a fallback recipient meta-address. No ENS record is standardized and no measured registrant sets it; the ERC-6538 registry is the only source.

### Fixed

- Center the disconnected Activity card and its **Connect wallet** button in the full layout.

## [0.2.1] - 2026-11-29

### Added

- An over-the-maximum decline offers a one-tap retry just under the served ceiling (`amountAboveMaximumRetry`: 0.3% under `max_from_amount` unless the cap is on the destination leg, 1% under the converted `max_order_usd`): "Try a smaller amount: {amount} {token}". It appears only while the form names the declined request's origin chain and token, and only for an amount below the one that declined. `max_order_usd` converts at a live price only (USD stables read $1); with none, no figure is offered. A destination unit cap offers no retry amount.

### Changed

- Depend on `@xochi/client` 0.3.1, which reads the quote-bounds decline hints and buckets the no-liquidity figure.

## [0.2.0] - 2026-11-28

### Added

- Metatarz Canton connection, read-only ledger check and public MainNet Scan receipt check in Send, and Trade recipient autofill from the active Metatarz party, all behind the `metatarz` setting.

### Changed

- **Breaking:** replace `metatarzTestnetConnection` with `metatarz: { network: "canton:mainnet" | "canton:testnet" }`, off when unset. With `canton:mainnet`, Send requires a MainNet wallet, and Trade fills a Canton recipient from Metatarz only when the configured network matches the destination. Send offers no direct transfer from the wallet.
- Depend on `@xochi/client` 0.3.0, which accepts quote previews that carry no `intent_id` or `quote_id`.

## [0.1.8] - 2026-11-27

### Added

- Show a selectable support code and a **Copy support code** button when a failed quote includes one. Users can paste the code into a private report.
- Show a selectable and copyable support code and a private report link for eligible failures in the active Swap panel. Status requests opt in only for the connected order owner with a wallet-bound session. Retry or replacement clears the code, and stale replies cannot restore it.

### Changed

- Show the verified Canton Coin artwork for `CC` and prioritize the eligible Canton destination in the ordinary Receive network picker so it is visible without scrolling. Capability-derived eligibility, the route matrix, and production gating are unchanged.

### Fixed

- Pass chain-specific ERC-3009 recipient pins to the trade machine so a deployment can authorize its Arc USDC recipient independently. The hosted Arc fix requires the build to supply the verified Arc pin for each environment.

## [0.1.7] - 2026-11-25

### Fixed

- Distinguish a pending Robinhood network-add request from MetaMask acknowledging it while the site remains on another chain. The recovery action rechecks the active network without treating request acknowledgement as a successful network switch.
- Hand embedded Peer Buy off to a fresh standalone staging-compatible review when the extension bridge is unavailable, and renew an exact quote whose terms are unchanged except for a fresh expiry. Review continues to reject changed economics, maker, payee, settlement, or already-expired offers before any order, payment, or signature.

## [0.1.6] - 2026-11-25

### Added

- Offer an explicit **Add Robinhood to MetaMask** action when a hosted swap needs Robinhood mainnet. The shared wallet operation prevents repeated taps or late switch responses from opening duplicate add prompts.

### Fixed

- Reconcile hosted-wallet network switches after the user returns from the wallet, including providers that acknowledge a request before updating `eth_chainId` or never emit `chainChanged`. Robinhood setup can recover when the add request never replies, and a stalled read can be replaced with **Check network again** without allowing results from an older wallet session to advance the trade.

## [0.1.5] - 2026-11-25

### Changed

- Use the approved official Canton Network artwork in network UI and the Paxos PYUSD artwork in token UI. Canton Coin keeps the `CC` letter fallback pending a first-party coin mark; route behavior and Pay/Receive guidance are unchanged.

## [0.1.4] - 2026-11-25

### Changed

- Distinguish the Pay and Receive network pickers and searches. Canton is identified as a receive-only public destination over the currently advertised Base USDC route in the widget and configurator, without broadening capability-based route eligibility.
- Explain unsupported payment apps and currencies, unavailable offers and failed lookups in Peer Buy. A connected wallet can inspect Buy offers with a zero balance, and empty results expire at their freshness boundary.
- Explain verified Base USDC shortfalls in direct Cash out, including the available and requested amounts when reducing the amount may help. Stale estimates are discarded when the selection or balance changes while they load.

## [0.1.3] - 2026-11-24

### Added

- A stealth swap's receipt offers Claim in place while the keys are unlocked and the wallet is signed in. It claims only the payment that is exactly this swap's payout (chain, token and amount); otherwise, or for a resumed swap, it hands off to Claims.

### Changed

- Stealth setup requires a signature that recovers to the connected address, on every connector. A contract wallet's signature (chain-bound or published) is refused instead of seeding keys.

### Fixed

- Claims no longer dead-ends on locked Stealth keys. One action signs in (if needed), sets up or unlocks the keys with a wallet signature (if needed), then scans; the post-sign-in scan never runs keyless. The action is single-flight: repeated clicks join the pending sign-in or signature instead of prompting again.
- Stealth secret keys are scoped to the wallet (address and connector), not the network: switching networks keeps them unlocked and keeps scanned payments claimable. Address change, connector change, reconnect, disconnect and reload still lock them and zero their bytes. Keys are never persisted, and the signature they derive from is no longer kept in wagmi's mutation state.
- With a wallet session, Claims shows what is waiting before any key signature ("4.98 DAI waiting on Base. Sign to unlock and claim."), from the wallet's claimable settlements and its own activity; the Swap and Activity notices name the amounts and point to Claims.
- A wallet never set up on this device is offered "Set up"; keys set up on any chain read "Keys locked. Sign to unlock". The Register hint says it is only for receiving payments from others and is not needed to claim. Registering no longer disables Scan.

## [0.1.2] - 2026-11-23

### Added

- Deployment setting `cantonLive` (off unless exactly `true`) replaces the compile-time `CANTON_DESTINATION_LIVE = false`, so a deploy turns the Canton destination on per build (staging) and production stays off. Even on, Canton is offered only while the live matrix advertises it with an exact route; the `escrows` pins reach the trade machine only while it is on (`machineEscrowPins`).

### Changed

- `configureWidget` rejects a malformed `escrows` pin (non-numeric chain id, a zero or non-address value, or a mixed-case address with a bad EIP-55 checksum) instead of passing it to the machine. The refund panel still reads the pins ungated.

## [0.1.1] - 2026-11-20

### Fixed

- Default to exact Permit2 approvals, require explicit consent for unlimited approval, and identify confirmed execution failures where no funds moved (xochi-fi/xochi-widget#177).
- Adopt a host wallet that already has an account without prompting again on mobile, and request accounts before attempting a chain switch (xochi-fi/xochi-widget#178).

- Clear the React 19 release gate with documented WalletConnect 2.26 overrides
  for npm, pnpm, and Yarn. The packed consumer requires zero React peer problems.
  Review of the Reown license remains an open legal item outside this release gate.

## [0.1.0] - 2026-11-18

### Changed

- Pre-release embed contract change: Cash out (`offramp`) joins Buy and Swap under Trade. Send offers Wallet address and Stealth. Legacy `payment_app` URL entries are dropped. The configurator and its snippets use the updated contract. Bridge protocol v1 is unchanged.

### Added

- Release hardening for the ramp and Send (xochi-sdk#180). Inside an iframe, Buy and Cash out stay unexecutable until a current-protocol host pins the frame, and say so (waiting, or a permanent refusal for a legacy loader). New deployment setting `onrampCanaryCapAtomic` (per-purchase cap, unset by default, enforced before any rail read), beside `offrampCanaryCapAtomic`. Activity resumes a submitted purchase or open cash-out when narrowing has removed Buy or Cash out. Ramp host events are deduplicated per fact, and a reload continues the stored `rampRef` instead of announcing a second operation. Setup prose for Peer's linked-session sign-in (the production `/v3/sign` 401) and `maker_account_setup`. Stealth copy discloses that Xochi sees the recipient's meta-address. Ramp call-to-action buttons use the shared button style. A release privacy test drives each ramp and Send flow through a scripted host and asserts nothing forbidden reaches messages, storage, logs or reports.

- Route a supported source asset into public Base USDC before Trade/Cash out (#179), with independent Xochi and Peer approvals and receipts. Peer stays blocked until route completion and fresh spendable wallet balance reads, including at Peer approval. Peer failure preserves the completed route and explains wallet versus escrow recovery. Show sanitized maker order totals and cancel superseded maker discovery reads.

- Optional Xochi routing after confirmed Peer Buy delivery and payout hold release (#178). A fresh quote and separate wallet approval can route Base USDC to a live supported EVM asset, the wallet's Stealth keys or another recipient's meta-address. The route keeps its own preview, expiry, status and receipt; failure preserves Peer completion and names the Base USDC wallet, retry quotes only Xochi, and skip keeps USDC. Existing Xochi Activity records the route without recipient keys or Peer handles; reload polls the original Xochi intent rather than resubmitting.

- Extract the complete hosted trading widget: wallet/Stealth providers, route selection, quote/sign/execute flows, claims, history, recovery, activity and agent panels, session adapters, styles, fonts and assets.
- Export the separate lightweight iframe configurator, shared configuration model, stylesheet and browser modules used by the private affiliate dashboard.
- Accept explicit immutable deployment settings and own the iframe bridge through widget mount/unmount, preserving signing consent, security pins and storage formats.
- Preserve the existing host's live theme updates with public loader `0.5.0`, including wallet dialogs and auto resolution, without resetting the frame or trading state.
- Replace the private shared-package dependency with public client and signer exports. Add isolated packed-consumer and published-dependency release gates.
- Canton Coin destination (xochi-sdk#116), behind `CANTON_DESTINATION_LIVE` (off): Base USDC -> Canton Coin to a Canton party, offered only while the live matrix advertises Canton (`cvm`) with an exact route, as a destination only, Canton Coin only, public only (Stealth and Shielded disabled). The party is validated with the client parser and sent byte for byte as typed. Recipient readiness copy and an actionable `recipient_not_preapproved` refusal. The escrow panel reads Riddler's attested `cantonUpdateId` and the Base lock (never a gateway completion or a balance), shows `refundableAt`, links the lock, the escrow and the Canton update (`https://ccview.io/updates/<id>`), and sends the taker's `refund(orderId)` from the injected wallet once it opens. New deployment setting `escrows` (the reviewed `RiddlerEscrow` per origin chain), passed to the machine only while the flag is on. Resume, local activity and embed parameters refuse Canton while it is off.
- Trade, Send, Activity and Claims tabs (xochi-sdk#193), replacing Swap, Activity and Claims. Trade holds Buy, Swap and Cash out. Send picks a destination: `address` (a public ERC-20 transfer on the wallet's chain, with chain-checked recipient validation, an exact-amount review and an explicit wallet approval; the public hash is shown and logged to Activity under the new `xochi_local_sends:<wallet>` key) and `stealth` (the existing Stealth settlement to your own stealth keys, handed to the Swap card with Stealth selected; key setup stays an explicit step). Tabs, modes and destinations share one roving-tabindex tablist, and their ids match the embed contract (`trade | send | activity | claims`, `onramp | swap | offramp`, `address | stealth`). Existing storage keys, embed URLs and `layout=swap` are unchanged.
- Send > Stealth can pay someone else's ERC-5564 stealth meta-address (xochi-sdk#199). "Someone else" takes a pasted `st:eth:0x...`, parsed strictly (prefix, exact length, hex, two compressed secp256k1 points on the curve, not a publicly known spending key) and refused with a reason otherwise; a review shows it abbreviated with a full copy, both networks, the amount and the asset. The Swap card quotes Stealth with those public keys in place of the wallet's own (no key setup, no signature on the way), names the recipient while it holds, and drops it with a toast the moment the order leaves Stealth. The flow's ending, Activity and Retry say the recipient claims it: the record keeps only `stealthPayee: "other"`, never their keys, offers no claim and refuses a retry. Copy states Stealth hides the recipient's address link, not the funding transaction, amount or timing.

- Live Peer rail availability (xochi-sdk#174) in Trade/Buy and Trade/Cash out. The critical privacy and liveness facts come before any rail; fresh `available` offers form a native radio group, and setup-required, temporarily unavailable (with retry time), unsupported, unknown and expired rails stay readable with a textual reason and next step. Offers expire in place at `valid_until`; amount/currency changes refetch and discard superseded responses. Selecting a rail executes nothing. The full layout now applies the host's `initialTab`, `tabs`, `initialMode`, `modes`, `sendDestinations`, `fiatCurrency` and `rampProviders` (narrowing only).
- Peer cash-out from Trade/Cash out (xochi-sdk#177): estimate, review (platform, currency, own-account payee masked after entry, deposit, approximate payout, public Base transaction), explicit wallet approvals for the USDC allowance and the deposit, order progress (awaiting buyer, matched, partly paid, delivered, returned), withdrawal of unmatched USDC through its own approval, and reload resume from the protected deposit mapping without a second deposit. A stale estimate cannot be confirmed; a non-Base-USDC source is shown as needing a separate Xochi route. Activity lists a sanitized summary under the new `xochi_local_offramps:<wallet>` key. New deployment settings `peerReferralCode` (unset by default; no code sent when unset) and `offrampCanaryCapAtomic` (per-cash-out cap, enforced before review).

- Resume and recover interrupted Peer onramps (xochi-sdk#176). Buy keeps sanitized operation summaries under the new `xochi_local_ramps` key (beside S4's `xochi:ramp/1:` snapshots; existing keys unchanged): rail, reviewed amounts, quote expiry, bounded state and the public bound wallet, never intent hashes, payment recipients, proofs, sessions or URLs. Reload or a lost view resumes the existing operation by its widget-minted id: a read-only lookup re-finds the signaled intent, one status reconciliation runs, and the shared step view continues without a second intent (a captured payment is re-captured, never re-paid). In-doubt shows "do not start another transfer" with status reconciliation only; a held payout shows an estimated release date that is never a guarantee; a quote expired before submission says no transfer was submitted. A purchase bound to another wallet names that wallet and cannot continue; only an unsubmitted one may be abandoned. While this wallet has an unsettled submitted purchase, no new rail can be chosen. Activity lists the connected wallet's purchases. Focus moves to the current step on resume and on return from the Peer extension or app.

### Fixed

- Read every Arc ERC-20 wallet balance (Circle EURC as well as USDC, and any token the live matrix advertises on Arc) through the balance endpoint, so an Arc EURC holding no longer shows as unknown.
- Preserve Tron USDT tag/refund retry prefills without allocating or signing on
  mount. Keep the accepted tag through funding, history refresh and recovery;
  stored deposit facts still require the independently pinned attestation.
- Reject stale-amount confirmation and clear quote identity when Send is cleared.
- Name verified Tron refund destinations instead of assuming the sender, and
  keep long zk.money tags inside mobile and desktop confirmation/history layouts.
- Show exact live Stealth receive choices and unsupported-pair guidance before amount entry, while preserving explicit presets, host locks and Public selection.
- Require explicit asset selection when a live Stealth chain needs a different receive token; leave zk.money without retaining its tag or repairing the source.
- Name the live Stealth networks the picker would offer for the selected source beside the privacy controls before Stealth is selected, preserving the hosted widget's guidance; the open picker's exact-route guidance replaces it.
- Preserve integration-only browser initialization through package tree-shaking.
- Isolate framed Wagmi storage/discovery and reuse each bridge's config, preserving connected wallets across theme renders without relaxing auto-connect consent.
- Add an anonymous, exact published-prerequisite consumer mode alongside the explicitly local-artifact rehearsal.
- Revoke abandoned key-setup and sign-in attempts on teardown; publish reconnect authority changes even when React batches the transition, without retaining secret buffers or stale claim UI.
- Verify the default installed dependency graph without copying workspace overrides into the isolated consumer.
- Reconcile the workspace lockfile with its declared WalletConnect, UUID and WebSocket overrides using npm 10.
- Fail packing when declared files, licenses, notices or export targets are missing, and check redistribution permission in widget CI.
- Keep RainbowKit CSS in the stylesheet entry rather than emitted wallet-provider
  declarations, so strict isolated consumers need no ambient CSS shim.
- Reuse the existing wallet/session authority repair: synchronously revoke scanned
  keys on wallet/key/session changes, reject late scan/prepare replies, and verify
  authority immediately before signing. Preserve already-submitted outcomes.
- Scope history and authentication responses to the initiating session generation.
  Preserve explicit bridge ownership and consumer resubscription across effect restarts.
- Replace the dead mainnet and Polygon RPC fallbacks (`cloudflare-eth.com`,
  `polygon-rpc.com`) with `eth.drpc.org` and `polygon.drpc.org`, as the hosted
  widget did.
- Show the USDC icon for bridged USDC (`USDC_E`) on the send leg.
- Consume explicit sign-in scans through the fresh authenticated scanner. Wallet,
  chain, connector and session changes cancel the pending scan instead of moving
  it to another authority.
- Release Stealth setup loading when its wallet authority is revoked, including
  same-wallet connector changes and reconnects. Obsolete signature replies cannot
  clear a newer attempt's loading or replace its keys/cache.

No package has been published or host deployment changed by this extraction. Release versions require approval; the production host cutover follows real package publication.
