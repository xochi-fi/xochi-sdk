# Solver RFC: notes and measurements

## Reserve derivability (from section 4.2)

- **Withholding the reserve removes a field, not its derivability**
  (measured, Riddler `docs/economics/AUCTION-DISCLOSURE-MEMO.md` §7.1,
  internal). On four live prod quotes
  `to_amount = from_amount × (1 − total_bps/10000)` exactly, invariant to
  corridor and to a 14× change in the gas floor, and the schedule that supplies
  `total_bps` ships in this package (`SPEC.md` §4, `fee/vectors.json`). So a
  panel member holding `@xochi/spec` reconstructs the reserve from
  `fromAmount` to the wei once it knows the taker's fee tier (`σ_r = 0`,
  measured on standard-tier quotes). The tier is the one input the
  announcement withholds (`trustScore` is not announced), worth the stable
  spread `22/19/15/12/10`: the memo scores it at 12 bps of effective window,
  worth 1.33 bps of taker improvement at a 33% panel win rate (memo §2.3), and
  zero for a taker whose tier the panel can guess. Under a quote-time
  announcement `minOutput` inverts to the reserve through the public announce
  margin. This RFC therefore claims only that the reserve is **not disclosed**
  (§2.1), not that it is unpredictable. The genuinely private component (an
  inventory / live-executable skew, memo D1d) or an explicitly sized bin (D1b)
  is outstanding Riddler pricing-engine work and changes no schema, so nothing
  on the wire will announce its arrival; a solver MUST NOT read the withdrawal
  as evidence that the reserve cannot be computed.
