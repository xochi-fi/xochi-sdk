/**
 * @xochi/client: a client for the Xochi trade API (`https://api.xochi.fi/api/*`).
 *
 * - The wire contract and shared vocabulary (chains, statuses, schemas).
 * - The trade lifecycle as a pure state machine: `update(model, msg)`.
 * - A transport over the Worker API: `createXochiClient`.
 * - Pre-sign fund-safety checks, from `@xochi/signer`, run by the machine at
 *   quote ingest and exported for hosts that drive their own flow.
 * - The layered fee reference (SPEC.md Section 4): the published schedule, the
 *   deterministic breakdown it implies, and the reconciliation check a served
 *   `fee_breakdown` must pass.
 * - Escrow order tracking (SPEC.md §5.2): progress, the lock read, the refund.
 */

export * from "./shared/index.js";
export * from "./machine/index.js";
export * from "./transport/client.js";
export { createRelayProofFetch } from "./transport/relayProof.js";
export * from "./claim.js";
export * from "./claimErrors.js";
export * from "./fee.js";
export * from "./capabilities.js";
export * from "./routeModel.js";
export * from "./quoteBounds.js";
export * from "./settlementEligibility.js";
export * from "./trustFeatures.js";
export * from "./ramp.js";
export * from "./escrow.js";
export type {
  MethodPin,
  PinnedEscrows,
  PinnedPullRecipients,
  PreparedClaim,
  PreparedSweep,
  VerifiedEscrowOrder,
} from "@xochi/signer";
export {
  advertisedConversionPairs,
  advertisedRoute,
  CANTON_COIN_MAINNET,
  CANTON_MAINNET_CHAIN_ID,
  isCantonPartyId,
  parseCapabilities,
  routeSupportsPrivacyMode,
  stealthFactoryFor,
} from "@xochi/signer";
export type {
  AdvertisedRouteQuery,
  CapabilityRoute,
  ChainRouteDestination,
  ConversionPair,
  RouteDestination,
  RouteOrigin,
  RoutePrivacyMode,
  SolverCapabilities,
  ZkMoneyRouteDestination,
} from "@xochi/signer";
export * from "./rampDiscovery.js";
export * from "./rampProvider.js";
export * from "./rampOperationStore.js";
export * from "./rampClient.js";
export * from "./xochiRampLeg.js";
