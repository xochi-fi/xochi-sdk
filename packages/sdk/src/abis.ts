/**
 * ABI definitions for ERC-8262 on-chain contracts.
 * Matches ERC-8262 src/interfaces/IERC8262Oracle.sol and IERC8262Verifier.sol.
 */

const COMPLIANCE_ATTESTATION_COMPONENTS = [
  { name: "subject", type: "address" },
  { name: "jurisdictionId", type: "uint8" },
  { name: "proofType", type: "uint8" },
  { name: "meetsThreshold", type: "bool" },
  { name: "timestamp", type: "uint256" },
  { name: "expiresAt", type: "uint256" },
  { name: "proofHash", type: "bytes32" },
  { name: "providerSetHash", type: "bytes32" },
  { name: "publicInputsHash", type: "bytes32" },
  { name: "verifierUsed", type: "address" },
] as const;

/** Errors from ERC-8262's AccessControl + Ownable2Step bases (Oracle and Verifier). */
const ACCESS_CONTROL_ERRORS = [
  { type: "error", name: "Unauthorized", inputs: [] },
  {
    type: "error",
    name: "NotRole",
    inputs: [
      { name: "role", type: "bytes32" },
      { name: "account", type: "address" },
    ],
  },
  {
    type: "error",
    name: "AlreadyHasRole",
    inputs: [
      { name: "role", type: "bytes32" },
      { name: "account", type: "address" },
    ],
  },
  {
    type: "error",
    name: "DoesNotHaveRole",
    inputs: [
      { name: "role", type: "bytes32" },
      { name: "account", type: "address" },
    ],
  },
  { type: "error", name: "InvalidRole", inputs: [{ name: "role", type: "bytes32" }] },
  { type: "error", name: "ZeroAddress", inputs: [] },
  { type: "error", name: "NotPendingOwner", inputs: [] },
  { type: "error", name: "OwnershipTransferExpired", inputs: [] },
] as const;

export const ORACLE_ABI = [
  // --- Core ---
  {
    type: "function",
    name: "submitCompliance",
    inputs: [
      { name: "jurisdictionId", type: "uint8" },
      { name: "proofType", type: "uint8" },
      { name: "proof", type: "bytes" },
      { name: "publicInputs", type: "bytes" },
      { name: "providerSetHash", type: "bytes32" },
    ],
    outputs: [
      {
        name: "attestation",
        type: "tuple",
        components: COMPLIANCE_ATTESTATION_COMPONENTS,
      },
    ],
    stateMutability: "nonpayable",
  },
  {
    type: "function",
    name: "checkCompliance",
    inputs: [
      { name: "subject", type: "address" },
      { name: "jurisdictionId", type: "uint8" },
    ],
    outputs: [
      { name: "valid", type: "bool" },
      {
        name: "attestation",
        type: "tuple",
        components: COMPLIANCE_ATTESTATION_COMPONENTS,
      },
    ],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "checkComplianceByType",
    inputs: [
      { name: "subject", type: "address" },
      { name: "jurisdictionId", type: "uint8" },
      { name: "proofType", type: "uint8" },
    ],
    outputs: [
      { name: "valid", type: "bool" },
      {
        name: "attestation",
        type: "tuple",
        components: COMPLIANCE_ATTESTATION_COMPONENTS,
      },
    ],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "submitComplianceBatch",
    inputs: [
      { name: "jurisdictionId", type: "uint8" },
      { name: "proofTypes", type: "uint8[]" },
      { name: "proofs", type: "bytes[]" },
      { name: "publicInputs", type: "bytes[]" },
      { name: "providerSetHashes", type: "bytes32[]" },
    ],
    outputs: [
      {
        name: "attestations",
        type: "tuple[]",
        components: COMPLIANCE_ATTESTATION_COMPONENTS,
      },
    ],
    stateMutability: "nonpayable",
  },
  // --- Historical ---
  {
    type: "function",
    name: "getHistoricalProof",
    inputs: [{ name: "proofHash", type: "bytes32" }],
    outputs: [
      {
        name: "attestation",
        type: "tuple",
        components: COMPLIANCE_ATTESTATION_COMPONENTS,
      },
    ],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "getProofType",
    inputs: [{ name: "proofHash", type: "bytes32" }],
    outputs: [{ name: "proofType", type: "uint8" }],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "getAttestationHistory",
    inputs: [
      { name: "subject", type: "address" },
      { name: "jurisdictionId", type: "uint8" },
    ],
    outputs: [{ name: "proofHashes", type: "bytes32[]" }],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "getAttestationHistoryPaginated",
    inputs: [
      { name: "subject", type: "address" },
      { name: "jurisdictionId", type: "uint8" },
      { name: "offset", type: "uint256" },
      { name: "limit", type: "uint256" },
    ],
    outputs: [
      { name: "proofHashes", type: "bytes32[]" },
      { name: "total", type: "uint256" },
    ],
    stateMutability: "view",
  },
  // --- Config ---
  {
    type: "function",
    name: "providerConfigHash",
    inputs: [],
    outputs: [{ name: "configHash", type: "bytes32" }],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "attestationTTL",
    inputs: [],
    outputs: [{ name: "ttl", type: "uint256" }],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "updateProviderConfig",
    inputs: [
      { name: "newConfigHash", type: "bytes32" },
      { name: "metadataURI", type: "string" },
      // Audit F-2: providerIds bound atomically with the new config so the
      // denylist enforcement is in effect before any proof can reference it.
      { name: "providerIds", type: "uint256[]" },
    ],
    outputs: [],
    stateMutability: "nonpayable",
  },
  {
    type: "function",
    name: "updateAttestationTTL",
    inputs: [{ name: "newTTL", type: "uint256" }],
    outputs: [],
    stateMutability: "nonpayable",
  },
  {
    type: "function",
    name: "configHistoryLength",
    inputs: [],
    outputs: [{ name: "count", type: "uint256" }],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "configHistoryAt",
    inputs: [{ name: "index", type: "uint256" }],
    outputs: [{ name: "configHash", type: "bytes32" }],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "revokeConfig",
    inputs: [{ name: "configHash", type: "bytes32" }],
    outputs: [],
    stateMutability: "nonpayable",
  },
  {
    type: "function",
    name: "isValidConfig",
    inputs: [{ name: "configHash", type: "bytes32" }],
    outputs: [{ name: "valid", type: "bool" }],
    stateMutability: "view",
  },
  // --- Merkle roots ---
  {
    type: "function",
    name: "registerMerkleRoot",
    inputs: [
      { name: "proofType", type: "uint8" },
      { name: "merkleRoot", type: "bytes32" },
    ],
    outputs: [],
    stateMutability: "nonpayable",
  },
  {
    type: "function",
    name: "revokeMerkleRoot",
    inputs: [
      { name: "proofType", type: "uint8" },
      { name: "merkleRoot", type: "bytes32" },
    ],
    outputs: [],
    stateMutability: "nonpayable",
  },
  {
    type: "function",
    name: "isValidMerkleRoot",
    inputs: [
      { name: "proofType", type: "uint8" },
      { name: "merkleRoot", type: "bytes32" },
    ],
    outputs: [{ name: "valid", type: "bool" }],
    stateMutability: "view",
  },
  // --- Reporting thresholds ---
  {
    type: "function",
    name: "registerReportingThreshold",
    inputs: [{ name: "threshold", type: "bytes32" }],
    outputs: [],
    stateMutability: "nonpayable",
  },
  {
    type: "function",
    name: "revokeReportingThreshold",
    inputs: [{ name: "threshold", type: "bytes32" }],
    outputs: [],
    stateMutability: "nonpayable",
  },
  {
    type: "function",
    name: "isValidReportingThreshold",
    inputs: [{ name: "threshold", type: "bytes32" }],
    outputs: [{ name: "valid", type: "bool" }],
    stateMutability: "view",
  },
  // --- Per-provider credential roots ---
  {
    type: "function",
    name: "setProviderPublisher",
    inputs: [
      { name: "providerId", type: "uint256" },
      { name: "publisher", type: "address" },
    ],
    outputs: [],
    stateMutability: "nonpayable",
  },
  {
    type: "function",
    name: "setCredentialSigner",
    inputs: [
      { name: "providerId", type: "uint256" },
      { name: "signer", type: "address" },
    ],
    outputs: [],
    stateMutability: "nonpayable",
  },
  {
    type: "function",
    name: "getCredentialSigner",
    inputs: [{ name: "providerId", type: "uint256" }],
    outputs: [{ name: "", type: "address" }],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "publishCredentialRoot",
    inputs: [
      { name: "providerId", type: "uint256" },
      { name: "root", type: "bytes32" },
      { name: "cid", type: "string" },
      { name: "notBefore", type: "uint64" },
      { name: "notAfter", type: "uint64" },
      { name: "signature", type: "bytes" },
    ],
    outputs: [],
    stateMutability: "nonpayable",
  },
  {
    type: "function",
    name: "revokeCredentialRoot",
    inputs: [{ name: "root", type: "bytes32" }],
    outputs: [],
    stateMutability: "nonpayable",
  },
  {
    type: "function",
    name: "isValidCredentialRoot",
    inputs: [{ name: "root", type: "bytes32" }],
    outputs: [{ name: "valid", type: "bool" }],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "getCredentialRoot",
    inputs: [{ name: "root", type: "bytes32" }],
    outputs: [
      {
        name: "info",
        type: "tuple",
        components: [
          { name: "providerId", type: "uint256" },
          { name: "registeredAt", type: "uint64" },
          { name: "revoked", type: "bool" },
        ],
      },
    ],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "getProviderPublisher",
    inputs: [{ name: "providerId", type: "uint256" }],
    outputs: [{ name: "publisher", type: "address" }],
    stateMutability: "view",
  },
  // --- Signer pubkey hashes (signed-signals proofs) ---
  {
    type: "function",
    name: "registerSignerPubkeyHash",
    inputs: [
      { name: "signerPubkeyHash", type: "bytes32" },
      { name: "providerId", type: "uint256" },
    ],
    outputs: [],
    stateMutability: "nonpayable",
  },
  {
    type: "function",
    name: "revokeSignerPubkeyHash",
    inputs: [{ name: "signerPubkeyHash", type: "bytes32" }],
    outputs: [],
    stateMutability: "nonpayable",
  },
  {
    type: "function",
    name: "isValidSignerPubkeyHash",
    inputs: [{ name: "signerPubkeyHash", type: "bytes32" }],
    outputs: [{ name: "valid", type: "bool" }],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "signerProvider",
    inputs: [{ name: "signerPubkeyHash", type: "bytes32" }],
    outputs: [{ name: "providerId", type: "uint256" }],
    stateMutability: "view",
  },
  // --- Provider sets bound to a config (v2: provider_set_hash registry) ---
  {
    type: "function",
    name: "registerProviderSetHash",
    inputs: [
      { name: "configHash", type: "bytes32" },
      { name: "providerSetHash", type: "bytes32" },
    ],
    outputs: [],
    stateMutability: "nonpayable",
  },
  {
    type: "function",
    name: "revokeProviderSetHash",
    inputs: [
      { name: "configHash", type: "bytes32" },
      { name: "providerSetHash", type: "bytes32" },
    ],
    outputs: [],
    stateMutability: "nonpayable",
  },
  {
    type: "function",
    name: "isValidProviderSetHash",
    inputs: [
      { name: "configHash", type: "bytes32" },
      { name: "providerSetHash", type: "bytes32" },
    ],
    outputs: [{ name: "valid", type: "bool" }],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "isRevokedProviderSetHash",
    inputs: [
      { name: "configHash", type: "bytes32" },
      { name: "providerSetHash", type: "bytes32" },
    ],
    outputs: [{ name: "", type: "bool" }],
    stateMutability: "view",
  },
  // --- Attestation revocation ---
  {
    type: "function",
    name: "isAttestationValid",
    inputs: [{ name: "proofHash", type: "bytes32" }],
    outputs: [{ name: "valid", type: "bool" }],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "isAttestationRevoked",
    inputs: [{ name: "proofHash", type: "bytes32" }],
    outputs: [{ name: "", type: "bool" }],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "invalidateAttestation",
    inputs: [{ name: "proofHash", type: "bytes32" }],
    outputs: [],
    stateMutability: "nonpayable",
  },
  {
    type: "function",
    name: "isRevokedConfig",
    inputs: [{ name: "configHash", type: "bytes32" }],
    outputs: [{ name: "revoked", type: "bool" }],
    stateMutability: "view",
  },
  // Public constants exposed via getters (so dApps can read them at call time)
  {
    type: "function",
    name: "CREDENTIAL_ROOT_TTL",
    inputs: [],
    outputs: [{ name: "", type: "uint256" }],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "PATTERN_STRUCTURING",
    inputs: [],
    outputs: [{ name: "", type: "uint8" }],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "PATTERN_VELOCITY",
    inputs: [],
    outputs: [{ name: "", type: "uint8" }],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "PATTERN_ROUND_AMOUNT",
    inputs: [],
    outputs: [{ name: "", type: "uint8" }],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "MAX_RISK_SCORE_BPS",
    inputs: [],
    outputs: [{ name: "", type: "uint256" }],
    stateMutability: "view",
  },
  // --- Emergency ---
  {
    type: "function",
    name: "pause",
    inputs: [],
    outputs: [],
    stateMutability: "nonpayable",
  },
  {
    type: "function",
    name: "unpause",
    inputs: [],
    outputs: [],
    stateMutability: "nonpayable",
  },
  // --- Events ---
  {
    type: "event",
    name: "ComplianceVerified",
    inputs: [
      { name: "subject", type: "address", indexed: true },
      { name: "jurisdictionId", type: "uint8", indexed: true },
      { name: "meetsThreshold", type: "bool", indexed: false },
      { name: "proofHash", type: "bytes32", indexed: true },
      { name: "expiresAt", type: "uint256", indexed: false },
      { name: "previousExpiresAt", type: "uint256", indexed: false },
      { name: "proofType", type: "uint8", indexed: false },
    ],
  },
  {
    type: "event",
    name: "AttestationInvalidated",
    inputs: [
      { name: "proofHash", type: "bytes32", indexed: true },
      { name: "subject", type: "address", indexed: true },
    ],
  },
  {
    type: "event",
    name: "ProviderWeightsUpdated",
    inputs: [
      { name: "configHash", type: "bytes32", indexed: true },
      { name: "timestamp", type: "uint256", indexed: false },
      { name: "metadataURI", type: "string", indexed: false },
    ],
  },
  {
    type: "event",
    name: "AttestationTTLUpdated",
    inputs: [
      { name: "oldTTL", type: "uint256", indexed: false },
      { name: "newTTL", type: "uint256", indexed: false },
    ],
  },
  {
    type: "event",
    name: "ConfigRevoked",
    inputs: [{ name: "configHash", type: "bytes32", indexed: true }],
  },
  {
    type: "event",
    name: "MerkleRootRegistered",
    inputs: [
      { name: "proofType", type: "uint8", indexed: true },
      { name: "merkleRoot", type: "bytes32", indexed: true },
    ],
  },
  {
    type: "event",
    name: "MerkleRootRevoked",
    inputs: [
      { name: "proofType", type: "uint8", indexed: true },
      { name: "merkleRoot", type: "bytes32", indexed: true },
    ],
  },
  {
    type: "event",
    name: "ReportingThresholdRegistered",
    inputs: [{ name: "threshold", type: "bytes32", indexed: true }],
  },
  {
    type: "event",
    name: "ReportingThresholdRevoked",
    inputs: [{ name: "threshold", type: "bytes32", indexed: true }],
  },
  // --- Credential root events ---
  {
    type: "event",
    name: "ProviderPublisherSet",
    inputs: [
      { name: "providerId", type: "uint256", indexed: true },
      { name: "previous", type: "address", indexed: true },
      { name: "publisher", type: "address", indexed: true },
    ],
  },
  {
    type: "event",
    name: "CredentialRootPublished",
    inputs: [
      { name: "providerId", type: "uint256", indexed: true },
      { name: "root", type: "bytes32", indexed: true },
      { name: "cid", type: "string", indexed: false },
      { name: "registeredAt", type: "uint256", indexed: false },
    ],
  },
  {
    type: "event",
    name: "CredentialRootRevoked",
    inputs: [{ name: "root", type: "bytes32", indexed: true }],
  },
  {
    type: "event",
    name: "CredentialSignerSet",
    inputs: [
      { name: "providerId", type: "uint256", indexed: true },
      { name: "previous", type: "address", indexed: true },
      { name: "signer", type: "address", indexed: true },
    ],
  },
  {
    type: "event",
    name: "SignerPubkeyHashRegistered",
    inputs: [
      { name: "signerPubkeyHash", type: "bytes32", indexed: true },
      { name: "providerId", type: "uint256", indexed: true },
    ],
  },
  {
    type: "event",
    name: "SignerPubkeyHashRevoked",
    inputs: [{ name: "signerPubkeyHash", type: "bytes32", indexed: true }],
  },
  {
    type: "event",
    name: "ProviderSetHashRegistered",
    inputs: [
      { name: "configHash", type: "bytes32", indexed: true },
      { name: "providerSetHash", type: "bytes32", indexed: true },
    ],
  },
  {
    type: "event",
    name: "ProviderSetHashRevoked",
    inputs: [
      { name: "configHash", type: "bytes32", indexed: true },
      { name: "providerSetHash", type: "bytes32", indexed: true },
    ],
  },
  // --- Errors ---
  { type: "error", name: "ProofVerificationFailed", inputs: [] },
  { type: "error", name: "ProofAlreadyUsed", inputs: [{ name: "proofHash", type: "bytes32" }] },
  { type: "error", name: "NonCanonicalProof", inputs: [{ name: "wordIndex", type: "uint256" }] },
  { type: "error", name: "InvalidTTL", inputs: [] },
  { type: "error", name: "AttestationNotFound", inputs: [{ name: "proofHash", type: "bytes32" }] },
  { type: "error", name: "PublicInputMismatch", inputs: [] },
  { type: "error", name: "InvalidConfigHash", inputs: [{ name: "configHash", type: "bytes32" }] },
  { type: "error", name: "InvalidMerkleRoot", inputs: [{ name: "merkleRoot", type: "bytes32" }] },
  {
    type: "error",
    name: "InvalidReportingThreshold",
    inputs: [{ name: "threshold", type: "bytes32" }],
  },
  { type: "error", name: "CannotRevokeCurrentConfig", inputs: [] },
  { type: "error", name: "ProofResultNegative", inputs: [] },
  { type: "error", name: "SubmitterMismatch", inputs: [] },
  { type: "error", name: "ConfigAlreadyCurrent", inputs: [] },
  { type: "error", name: "AlreadyRegistered", inputs: [] },
  { type: "error", name: "NotRegistered", inputs: [] },
  { type: "error", name: "BatchLengthMismatch", inputs: [] },
  { type: "error", name: "EmptyBatch", inputs: [] },
  { type: "error", name: "BatchTooLarge", inputs: [] },
  {
    type: "error",
    name: "TimeWindowTooSmall",
    inputs: [
      { name: "timeWindow", type: "uint256" },
      { name: "minimum", type: "uint256" },
    ],
  },
  {
    type: "error",
    name: "TimeWindowTooLarge",
    inputs: [
      { name: "timeWindow", type: "uint256" },
      { name: "maximum", type: "uint256" },
    ],
  },
  {
    type: "error",
    name: "ProofTimestampStale",
    inputs: [
      { name: "proofTimestamp", type: "uint256" },
      { name: "blockTimestamp", type: "uint256" },
    ],
  },
  // --- Audit-fix errors ---
  // H-1: RISK_SCORE validation
  { type: "error", name: "InvalidRiskProofType", inputs: [{ name: "proofType", type: "uint256" }] },
  { type: "error", name: "InvalidRiskDirection", inputs: [{ name: "direction", type: "uint256" }] },
  {
    type: "error",
    name: "TrivialRiskBound",
    inputs: [
      { name: "boundLower", type: "uint256" },
      { name: "boundUpper", type: "uint256" },
    ],
  },
  {
    type: "error",
    name: "InvalidRiskBound",
    inputs: [
      { name: "boundLower", type: "uint256" },
      { name: "boundUpper", type: "uint256" },
    ],
  },
  // H-2: PATTERN analysis_type
  {
    type: "error",
    name: "InvalidAnalysisType",
    inputs: [{ name: "analysisType", type: "uint256" }],
  },
  // M-3: permanent config revocation
  {
    type: "error",
    name: "ConfigPermanentlyRevoked",
    inputs: [{ name: "configHash", type: "bytes32" }],
  },
  // C-1 / Phase 1 infra: per-provider credential roots
  {
    type: "error",
    name: "NotProviderPublisher",
    inputs: [
      { name: "providerId", type: "uint256" },
      { name: "caller", type: "address" },
    ],
  },
  {
    type: "error",
    name: "CredentialRootAlreadyPublished",
    inputs: [{ name: "root", type: "bytes32" }],
  },
  { type: "error", name: "CredentialRootNotFound", inputs: [{ name: "root", type: "bytes32" }] },
  { type: "error", name: "InvalidProviderId", inputs: [] },
  {
    type: "error",
    name: "CredentialRootExpired",
    inputs: [
      { name: "root", type: "bytes32" },
      { name: "registeredAt", type: "uint256" },
    ],
  },
  { type: "error", name: "RevokedCredentialRoot", inputs: [{ name: "root", type: "bytes32" }] },
  {
    type: "error",
    name: "CredentialRootProviderMismatch",
    inputs: [
      { name: "expected", type: "uint256" },
      { name: "actual", type: "uint256" },
    ],
  },
  // Per-proof-type pause
  { type: "error", name: "ProofTypePaused", inputs: [{ name: "proofType", type: "uint8" }] },
  { type: "error", name: "ProofTypeNotPaused", inputs: [{ name: "proofType", type: "uint8" }] },
  // Signed-variant gating (F-6 lockstep)
  {
    type: "error",
    name: "SignedSignalsRequired",
    inputs: [
      { name: "jurisdictionId", type: "uint8" },
      { name: "proofType", type: "uint8" },
    ],
  },
  {
    type: "error",
    name: "InvalidSignerPubkeyHash",
    inputs: [{ name: "signerPubkeyHash", type: "bytes32" }],
  },

  // COMPLIANCE_MULTI_SIGNED (0x09). errors.ts has decode cases for these, which
  // could never fire while the ABI entries were absent.
  {
    type: "error",
    name: "InvalidThresholdM",
    inputs: [{ name: "thresholdM", type: "uint8" }],
  },
  {
    type: "error",
    name: "DuplicateSigner",
    inputs: [{ name: "signerPubkeyHash", type: "bytes32" }],
  },
  {
    type: "error",
    name: "DuplicateSignerProvider",
    inputs: [{ name: "providerId", type: "uint256" }],
  },
  {
    type: "error",
    name: "AttestationAlreadyInvalidated",
    inputs: [{ name: "proofHash", type: "bytes32" }],
  },
  {
    type: "error",
    name: "InvalidMerkleRootProofType",
    inputs: [{ name: "proofType", type: "uint8" }],
  },
  {
    type: "error",
    name: "InsufficientSigners",
    inputs: [
      { name: "active", type: "uint8" },
      { name: "required", type: "uint8" },
    ],
  },
  {
    type: "error",
    name: "BelowJurisdictionMinProviders",
    inputs: [
      { name: "jurisdictionId", type: "uint8" },
      { name: "m", type: "uint8" },
      { name: "floor", type: "uint8" },
    ],
  },

  // Timestamp freshness and ratchet.
  {
    type: "error",
    name: "ProofTimestampInFuture",
    inputs: [
      { name: "proofTimestamp", type: "uint256" },
      { name: "blockTimestamp", type: "uint256" },
    ],
  },
  {
    type: "error",
    name: "ProofTimestampNotMonotonic",
    inputs: [
      { name: "proofTimestamp", type: "uint256" },
      { name: "lastTimestamp", type: "uint256" },
    ],
  },

  // v2: provider_set_hash bound to the config, and the multi-provider floor on 0x01 / 0x07.
  {
    type: "error",
    name: "MultiProviderRequired",
    inputs: [
      { name: "jurisdictionId", type: "uint8" },
      { name: "proofType", type: "uint8" },
      { name: "floor", type: "uint8" },
    ],
  },
  {
    type: "error",
    name: "InvalidProviderSetHash",
    inputs: [
      { name: "configHash", type: "bytes32" },
      { name: "providerSetHash", type: "bytes32" },
    ],
  },
  {
    type: "error",
    name: "SignerProviderNotInConfig",
    inputs: [
      { name: "providerId", type: "uint256" },
      { name: "configHash", type: "bytes32" },
    ],
  },
  {
    type: "error",
    name: "ProviderSetPermanentlyRevoked",
    inputs: [
      { name: "configHash", type: "bytes32" },
      { name: "providerSetHash", type: "bytes32" },
    ],
  },

  // Provider deny-list and config expansion.
  {
    type: "error",
    name: "ProviderDenied",
    inputs: [{ name: "providerId", type: "uint256" }],
  },
  {
    type: "error",
    name: "ConfigExpansionNotRegistered",
    inputs: [{ name: "configHash", type: "bytes32" }],
  },
  { type: "error", name: "EmptyProviderExpansion", inputs: [] },

  // Credential root signing.
  {
    type: "error",
    name: "CredentialRootAlreadyRevoked",
    inputs: [{ name: "root", type: "bytes32" }],
  },
  {
    type: "error",
    name: "CredentialSignerNotSet",
    inputs: [{ name: "providerId", type: "uint256" }],
  },
  {
    type: "error",
    name: "CredentialSignatureOutOfWindow",
    inputs: [
      { name: "notBefore", type: "uint64" },
      { name: "notAfter", type: "uint64" },
    ],
  },
  { type: "error", name: "InvalidCredentialSignature", inputs: [] },
  {
    type: "error",
    name: "InvalidSignatureLength",
    inputs: [{ name: "length", type: "uint256" }],
  },

  // Raised by the ProofTypes library through Oracle and Verifier calls.
  {
    type: "error",
    name: "InvalidProofType",
    inputs: [{ name: "proofType", type: "uint8" }],
  },
  {
    type: "error",
    name: "InvalidPublicInputLength",
    inputs: [
      { name: "proofType", type: "uint8" },
      { name: "expected", type: "uint256" },
      { name: "actual", type: "uint256" },
    ],
  },
  {
    type: "error",
    name: "UnalignedPublicInputs",
    inputs: [{ name: "length", type: "uint256" }],
  },
  {
    type: "error",
    name: "NonCanonicalPublicInput",
    inputs: [{ name: "inputIndex", type: "uint256" }],
  },

  // Pausable, AccessControl and Ownable2Step (ERC8262Oracle bases).
  { type: "error", name: "ContractPaused", inputs: [] },
  { type: "error", name: "ContractNotPaused", inputs: [] },
  {
    type: "error",
    name: "InvalidJurisdiction",
    inputs: [{ name: "jurisdictionId", type: "uint8" }],
  },
  ...ACCESS_CONTROL_ERRORS,
  // The router the Oracle verifies through (immutable).
  {
    type: "function",
    name: "verifier",
    inputs: [],
    outputs: [{ name: "", type: "address" }],
    stateMutability: "view",
  },
] as const;

export const VERIFIER_ABI = [
  {
    type: "function",
    name: "verifyProof",
    inputs: [
      { name: "proofType", type: "uint8" },
      { name: "proof", type: "bytes" },
      { name: "publicInputs", type: "bytes" },
    ],
    outputs: [{ name: "valid", type: "bool" }],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "verifyProofBatch",
    inputs: [
      { name: "proofTypes", type: "uint8[]" },
      { name: "proofs", type: "bytes[]" },
      { name: "publicInputs", type: "bytes[]" },
    ],
    outputs: [{ name: "valid", type: "bool" }],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "getVerifier",
    inputs: [{ name: "proofType", type: "uint8" }],
    outputs: [{ name: "verifier", type: "address" }],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "getVerifierVersion",
    inputs: [{ name: "proofType", type: "uint8" }],
    outputs: [{ name: "version", type: "uint256" }],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "verifyProofAtVersion",
    inputs: [
      { name: "proofType", type: "uint8" },
      { name: "version", type: "uint256" },
      { name: "proof", type: "bytes" },
      { name: "publicInputs", type: "bytes" },
    ],
    outputs: [{ name: "valid", type: "bool" }],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "getVerifierAtVersion",
    inputs: [
      { name: "proofType", type: "uint8" },
      { name: "version", type: "uint256" },
    ],
    outputs: [{ name: "verifier", type: "address" }],
    stateMutability: "view",
  },
  // --- Emergency revocation (immediate) ---
  {
    type: "function",
    name: "revokeVerifierVersion",
    inputs: [
      { name: "proofType", type: "uint8" },
      { name: "version", type: "uint256" },
    ],
    outputs: [],
    stateMutability: "nonpayable",
  },
  // --- Timelocked revocation (recommended path, audit I-3b) ---
  {
    type: "function",
    name: "proposeVersionRevocation",
    inputs: [
      { name: "proofType", type: "uint8" },
      { name: "version", type: "uint256" },
    ],
    outputs: [],
    stateMutability: "nonpayable",
  },
  {
    type: "function",
    name: "executeVersionRevocation",
    inputs: [
      { name: "proofType", type: "uint8" },
      { name: "version", type: "uint256" },
    ],
    outputs: [],
    stateMutability: "nonpayable",
  },
  {
    type: "function",
    name: "cancelVersionRevocation",
    inputs: [
      { name: "proofType", type: "uint8" },
      { name: "version", type: "uint256" },
    ],
    outputs: [],
    stateMutability: "nonpayable",
  },
  {
    type: "function",
    name: "getPendingRevocation",
    inputs: [
      { name: "proofType", type: "uint8" },
      { name: "version", type: "uint256" },
    ],
    outputs: [{ name: "readyAt", type: "uint256" }],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "REVOCATION_TIMELOCK",
    inputs: [],
    outputs: [{ name: "", type: "uint256" }],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "isVersionRevoked",
    inputs: [
      { name: "proofType", type: "uint8" },
      { name: "version", type: "uint256" },
    ],
    outputs: [{ name: "revoked", type: "bool" }],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "isVerifierRevoked",
    inputs: [
      { name: "proofType", type: "uint8" },
      { name: "verifier", type: "address" },
    ],
    outputs: [{ name: "revoked", type: "bool" }],
    stateMutability: "view",
  },
  // --- Events ---
  {
    type: "event",
    name: "VerifierVersionRevoked",
    inputs: [
      { name: "proofType", type: "uint8", indexed: true },
      { name: "version", type: "uint256", indexed: true },
      { name: "verifier", type: "address", indexed: true },
    ],
  },
  {
    type: "event",
    name: "VersionRevocationProposed",
    inputs: [
      { name: "proofType", type: "uint8", indexed: true },
      { name: "version", type: "uint256", indexed: true },
      { name: "readyAt", type: "uint256", indexed: false },
    ],
  },
  {
    type: "event",
    name: "VersionRevocationCancelled",
    inputs: [
      { name: "proofType", type: "uint8", indexed: true },
      { name: "version", type: "uint256", indexed: true },
    ],
  },
  // --- Errors ---
  { type: "error", name: "VerifierNotSet", inputs: [{ name: "proofType", type: "uint8" }] },
  { type: "error", name: "VerifierAlreadySet", inputs: [{ name: "proofType", type: "uint8" }] },
  {
    type: "error",
    name: "InvalidVersion",
    inputs: [
      { name: "proofType", type: "uint8" },
      { name: "version", type: "uint256" },
    ],
  },
  {
    type: "error",
    name: "TimelockNotElapsed",
    inputs: [
      { name: "proofType", type: "uint8" },
      { name: "readyAt", type: "uint256" },
    ],
  },
  { type: "error", name: "NoPendingProposal", inputs: [{ name: "proofType", type: "uint8" }] },
  { type: "error", name: "ProposalAlreadyPending", inputs: [{ name: "proofType", type: "uint8" }] },
  {
    type: "error",
    name: "VerifierAddressRevoked",
    inputs: [
      { name: "proofType", type: "uint8" },
      { name: "verifier", type: "address" },
    ],
  },
  {
    type: "error",
    name: "VersionRevoked",
    inputs: [
      { name: "proofType", type: "uint8" },
      { name: "version", type: "uint256" },
    ],
  },
  {
    type: "error",
    name: "CannotRevokeCurrentVersion",
    inputs: [{ name: "proofType", type: "uint8" }],
  },
  {
    type: "error",
    name: "AlreadyRevoked",
    inputs: [
      { name: "proofType", type: "uint8" },
      { name: "version", type: "uint256" },
    ],
  },
  { type: "error", name: "BatchLengthMismatch", inputs: [] },
  { type: "error", name: "EmptyBatch", inputs: [] },
  { type: "error", name: "BatchTooLarge", inputs: [] },

  // Verifier registration and per-proof-type pause.
  {
    type: "error",
    name: "CodehashMismatch",
    inputs: [
      { name: "verifier", type: "address" },
      { name: "expected", type: "bytes32" },
      { name: "actual", type: "bytes32" },
    ],
  },
  { type: "error", name: "NotAContract", inputs: [{ name: "addr", type: "address" }] },
  { type: "error", name: "NotCancelAuthorized", inputs: [{ name: "account", type: "address" }] },
  { type: "error", name: "ProofTypePaused", inputs: [{ name: "proofType", type: "uint8" }] },
  { type: "error", name: "ProofTypeNotPaused", inputs: [{ name: "proofType", type: "uint8" }] },

  // Raised by the ProofTypes library on verifyProof.
  { type: "error", name: "InvalidProofType", inputs: [{ name: "proofType", type: "uint8" }] },
  {
    type: "error",
    name: "InvalidPublicInputLength",
    inputs: [
      { name: "proofType", type: "uint8" },
      { name: "expected", type: "uint256" },
      { name: "actual", type: "uint256" },
    ],
  },
  {
    type: "error",
    name: "UnalignedPublicInputs",
    inputs: [{ name: "length", type: "uint256" }],
  },
  {
    type: "error",
    name: "NonCanonicalPublicInput",
    inputs: [{ name: "inputIndex", type: "uint256" }],
  },

  // Pausable, AccessControl and Ownable2Step (ERC8262Verifier bases).
  { type: "error", name: "ContractPaused", inputs: [] },
  { type: "error", name: "ContractNotPaused", inputs: [] },
  ...ACCESS_CONTROL_ERRORS,
] as const;

/**
 * ERC-8262 main at `78eab2c` (#73, #76): the Oracle entries the pinned Oracle
 * (`ORACLE_ABI`, the published deployments) lacks or changed, which an XIP-1
 * target SettlementRegistry depends on. Its constructor reverts against an
 * Oracle or router without `resumeCount`, `invalidationCount` or
 * `revocationCount`, so such a registry never sits beside a pinned Oracle.
 * `test/abi-target-drift.test.ts` holds these to main's forge artifacts.
 *
 * - `registerReportingThreshold(jurisdictionId, threshold)` replaces the
 *   pinned one-argument form (`ORACLE_ABI`), whose selector main lacks.
 * - `jurisdictionReportingThreshold`: the value `registerTrade` copies.
 * - `resumeCount`: bumped by every change that can lift a PATTERN block
 *   (unpause, `unpauseProofType(PATTERN)`, a reporting threshold becoming
 *   valid). A keeper re-marks blocked trades after it moves.
 * - `invalidationCount`: bumped by every `invalidateAttestation`.
 */
export const ORACLE_TARGET_ABI = [
  {
    type: "function",
    name: "registerReportingThreshold",
    inputs: [
      { name: "jurisdictionId", type: "uint8" },
      { name: "threshold", type: "bytes32" },
    ],
    outputs: [],
    stateMutability: "nonpayable",
  },
  {
    type: "function",
    name: "jurisdictionReportingThreshold",
    inputs: [{ name: "jurisdictionId", type: "uint8" }],
    outputs: [{ name: "threshold", type: "bytes32" }],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "resumeCount",
    inputs: [],
    outputs: [{ name: "count", type: "uint256" }],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "invalidationCount",
    inputs: [],
    outputs: [{ name: "count", type: "uint256" }],
    stateMutability: "view",
  },
  {
    type: "event",
    name: "JurisdictionReportingThresholdSet",
    inputs: [
      { name: "jurisdictionId", type: "uint8", indexed: true },
      { name: "threshold", type: "bytes32", indexed: false },
    ],
  },
] as const;

/**
 * ERC-8262 main at `78eab2c`: the router (`ERC8262Verifier`) entries the
 * pinned router (`VERIFIER_ABI`) lacks. `resumeCount` moves when a first
 * PATTERN verifier is set or the router or PATTERN is unpaused;
 * `revocationCount` with every verifier version revocation.
 */
export const VERIFIER_TARGET_ABI = [
  {
    type: "function",
    name: "resumeCount",
    inputs: [],
    outputs: [{ name: "count", type: "uint256" }],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "revocationCount",
    inputs: [],
    outputs: [{ name: "count", type: "uint256" }],
    stateMutability: "view",
  },
] as const;
