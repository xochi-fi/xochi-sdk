// Core classes
export { ERC8262Prover } from "./prover.js";
export { ERC8262Oracle, MAX_BATCH_SIZE } from "./oracle.js";
export { ERC8262Verifier } from "./verifier.js";
export { OracleLite } from "./oracle-lite.js";

// Circuit loaders (browser-safe only; Node loaders available via @xochi/sdk/node)
export { BrowserCircuitLoader } from "./circuits-browser.js";

// Encoding
export {
  encodePublicInputs,
  decodePublicInputs,
  encodeProof,
  normalizeInputs,
} from "./encoding.js";

// Recency
export {
  isProofRecent,
  assertProofRecent,
  chainProofTimestamp,
  ChainAheadOfClockError,
  DEFAULT_MAX_PROOF_AGE,
} from "./recency.js";

// Constants & proof type mappings
export {
  PROOF_TYPES,
  COMPLIANCE_PROOF_TYPES,
  JURISDICTIONS,
  DEFAULT_CONFIG_HASH,
  BPS_DENOMINATOR,
  PROOF_TYPE_NAMES,
  CIRCUIT_TO_PROOF_TYPE,
  PUBLIC_INPUT_COUNTS,
  PATTERN_TIME_WINDOW_MIN,
  PATTERN_TIME_WINDOW_MAX,
  MAX_PROVIDERS_MULTI,
  SNARK_SCALAR_FIELD,
  MIN_MULTI_PROVIDER_THRESHOLDS,
  proofTypeToCircuit,
  circuitToProofType,
} from "./constants.js";

// Deployment config (ERC-8262 deployments/<chainId>.json)
export {
  DEPLOYMENT_CHAIN_IDS,
  SUPPORTED_DEPLOYMENT_CHAIN_IDS,
  DEPLOYMENT_SCHEMA_VERSION,
  SUPPORTED_DEPLOYMENT_SCHEMA_VERSIONS,
  DeploymentSchema,
  DeploymentNotPublishedError,
  parseDeployment,
  getDeployment,
  deploymentProvider,
  deploymentBindsProviderSet,
  configProviders,
  type Deployment,
  type DeploymentChainId,
  type DeploymentProvider,
} from "./deployments.js";

// provider_set_hash (compute_provider_set_hash)
export {
  CONFIG_WEIGHT_COUNT,
  DEFAULT_CONFIG_WEIGHTS,
  MAX_PROVIDER_SET_SIZE,
  canonicalProviderSetHash,
  computeConfigHash,
  computeProviderSetHash,
} from "./provider-set.js";

// ATTESTATION (0x04) credential trees
export {
  DOMAIN_CREDENTIAL,
  DOMAIN_LEAF_VALUE,
  DOMAIN_INTERNAL,
  MERKLE_DEPTH,
  CredentialTree,
  computeCredentialHash,
  credentialLeaf,
  type Credential,
  type IssuedCredential,
} from "./credentials.js";

// Proof bundles (0x04 / 0x07 / 0x09)
export {
  BUNDLE_PROOF_TYPES,
  BUNDLE_PUBLIC_INPUT_NAMES,
  ProofBundler,
  bundlePublicInputs,
  bundlePublicInputsHash,
  decodeBundlePublicInputs,
  submitBundle,
  type BundleProofType,
  type ProofBundle,
  type AttestationBundleRequest,
  type ComplianceSignedBundleRequest,
  type ComplianceMultiSignedBundleRequest,
  type AttestationPublicInputs,
  type ComplianceSignedPublicInputs,
  type ComplianceMultiSignedPublicInputs,
  type DecodedBundlePublicInputs,
} from "./bundles.js";

// ABIs
export { ORACLE_ABI, VERIFIER_ABI, ORACLE_TARGET_ABI, VERIFIER_TARGET_ABI } from "./abis.js";

// Typed contract errors
export {
  ERC8262ContractError,
  SubmitterMismatchError,
  ProofAlreadyUsedError,
  NonCanonicalProofError,
  ProofTimestampStaleError,
  ProofTimestampInFutureError,
  ProofTimestampNotMonotonicError,
  TimeWindowTooSmallError,
  TimeWindowTooLargeError,
  EmptyBatchError,
  BatchTooLargeError,
  BatchLengthMismatchError,
  VersionRevokedError,
  VerifierAddressRevokedError,
  TimelockNotElapsedError,
  TradeAlreadyExistsError,
  TradeNotFoundError,
  AttestationNotFoundError,
  SignedSignalsRequiredError,
  InvalidSignerPubkeyHashError,
  InsufficientSignersError,
  BelowJurisdictionMinProvidersError,
  MultiProviderRequiredError,
  InvalidProviderSetHashError,
  SignerProviderNotInConfigError,
  ProviderSetPermanentlyRevokedError,
  DuplicateSignerError,
  InvalidThresholdMError,
  InvalidPublicInputLengthError,
  UnalignedPublicInputsError,
  NonCanonicalPublicInputError,
  SettlementRootMismatchError,
  PatternProofPredatesTradeError,
  TradeUnprovableError,
  ClosingBlockedTransientlyError,
  ClosingNotBlockedError,
  TransactionRevertedError,
  UnsupportedRegistryError,
  BatchReceiptError,
  OracleEventVersionError,
  BatchProofTypeMismatchError,
  BatchEventCountError,
  decodeContractError,
  withDecodedErrors,
} from "./errors.js";
export type { BatchVerifiedEvent } from "./errors.js";

// Tiers & privacy levels
export {
  TIERS,
  FEE_SCHEDULE,
  SURPLUS_SHARE_PCT,
  TRUST_THRESHOLDS,
  SHIELDED_MIN_SCORE,
  CATEGORY_MAX,
  PRIVACY_LEVELS,
  headlineBps,
  getFeeRate,
  getFeeBps,
  getFeeSchedule,
  getTierName,
  getTierFromScore,
  getNextTier,
  getMaxPrivacyLevel,
  getPrivacyLevel,
  isPrivacyLevelAllowed,
} from "./tiers.js";

// Scoring
export { ATTESTATION_MULTIPLIERS, calculateScoreFromAttestations } from "./scoring.js";

// Tier proofs
export {
  generateTierProof,
  generateHighestTierProof,
  decodeTierProofClaim,
  verifyTierProof,
  createScoreCommitment,
} from "./tier-proofs.js";

// XIP-1: Settlement splitting
export { planSplit, DEFAULT_SPLIT_CONFIG, MAX_SUB_TRADES } from "./split.js";
export { proveBatch, provePlan } from "./batch-prover.js";
export {
  SettlementRegistryClient,
  SETTLEMENT_REGISTRY_ABI,
  SETTLEMENT_REGISTRY_TARGET_ABI,
  UNPROVABLE_CAUSE,
  TRADE_TTL_SECONDS,
  MAX_TRADE_LIFETIME_SECONDS,
} from "./settlement-registry.js";

// XIP-2: Split settlement execution controls
export { assignVenues, DEFAULT_GAS_ESTIMATES, VENUE_MIN_SCORES } from "./venue-router.js";
export { DEFAULT_OVERHEAD_GAS } from "./settlement-gas.js";
export { scheduleDiffusion } from "./diffusion-scheduler.js";
export { proveLeg } from "./leg-proof.js";
export {
  planExecution,
  checkTotalDeviation,
  DEFAULT_EXECUTION_CONFIG,
  MAX_DIFFUSION_WINDOW,
} from "./execution-orchestrator.js";

// Input builders
export { buildComplianceInputs } from "./inputs/compliance.js";
export { buildComplianceSignedInputs } from "./inputs/compliance-signed.js";
export { buildComplianceMultiSignedInputs } from "./inputs/compliance-multi-signed.js";
export { buildRiskScoreInputs } from "./inputs/risk-score.js";
export { buildRiskScoreSignedInputs } from "./inputs/risk-score-signed.js";
export { buildPatternInputs, PatternTimestampPredatesTradeError } from "./inputs/pattern.js";
export { buildAttestationInputs } from "./inputs/attestation.js";
export { buildMembershipInputs } from "./inputs/membership.js";
export { buildNonMembershipInputs } from "./inputs/non-membership.js";

// Types
export type { CircuitName, CircuitLoader, CompiledCircuit, ProofResult } from "./types.js";
export type { ProofType, JurisdictionId } from "./constants.js";
export type {
  TierName,
  TierInfo,
  TierThreshold,
  ProviderCategory,
  CategoryScores,
  PrivacyLevelName,
  PrivacyLevel,
  AssetClass,
  FeeLayers,
} from "./tiers.js";
export type {
  DecodedTierProofClaim,
  TierProof,
  TierProofVerification,
  TierProofExpectations,
  TierProofOptions,
} from "./tier-proofs.js";
export type { ProverOptions } from "./prover.js";
export type {
  ComplianceAttestation,
  SubmitComplianceParams,
  BatchSubmitParams,
  BatchSubmitResult,
} from "./oracle.js";
export type {
  OracleLiteConfig,
  CheckComplianceOptions,
  ComplianceAttestationLite,
  ComplianceCheckResult,
  ProofVerificationResult as LiteProofVerificationResult,
  SimulationBlockTag,
} from "./oracle-lite.js";
export type {
  RiskScoreInput,
  RiskScoreThresholdInput,
  RiskScoreRangeInput,
} from "./inputs/risk-score.js";
export type {
  RiskScoreSignedInput,
  RiskScoreSignedThresholdInput,
  RiskScoreSignedRangeInput,
} from "./inputs/risk-score-signed.js";
export type { ComplianceInput } from "./inputs/compliance.js";
export type { ComplianceSignedInput, SignedSignalsBundle } from "./inputs/compliance-signed.js";
export type {
  ComplianceMultiSignedInput,
  MultiSignedSlot,
} from "./inputs/compliance-multi-signed.js";
export type { MembershipInput } from "./inputs/membership.js";
export type { NonMembershipInput } from "./inputs/non-membership.js";
export type { PatternInput } from "./inputs/pattern.js";
export type { AttestationInput } from "./inputs/attestation.js";
export type { SplitConfig, SplitPlan, SubTrade } from "./split.js";
export type { BatchProveResult } from "./batch-prover.js";
export type {
  LegStatus,
  MarkBlockedReason,
  MarkBlockedResult,
  MarkPolicy,
  Settlement,
  SubSettlement,
} from "./settlement-registry.js";
export type { VenueId, VenueAssignment, VenueConstraints } from "./venue-router.js";
export type { OverheadGas } from "./settlement-gas.js";
export type { ScheduledSubTrade } from "./diffusion-scheduler.js";
export type { LegProofInput, LegProofType } from "./leg-proof.js";
export type {
  ExecutionConfig,
  ExecutionPlan,
  ResolvedExecutionConfig,
} from "./execution-orchestrator.js";
