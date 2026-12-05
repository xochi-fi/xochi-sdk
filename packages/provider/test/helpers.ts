/** Fixed test signing key 0x01..0x20 (NOT a secret; below the secp256k1 order). */
export const TEST_PRIVATE_KEY = Uint8Array.from({ length: 32 }, (_, i) => i + 1);

/**
 * Signer vectors: digests the ERC-8262 circuits and contracts hard-code.
 * `sig.nr` / `multi_sig.nr` `test_parity_with_sdk_*` (Pedersen, 0x07/0x08/0x09)
 * and `EIP712CredentialRootParity.t.sol` (credential root). Any signer,
 * local or PKCS#11, must sign exactly these digests for these inputs.
 */
export const PARITY = {
  /** sig.nr::test_parity_with_sdk_signed_payload_hash (COMPLIANCE_SIGNED). */
  signedPayloadHash: "0x161ce9164a86defd6b8c44e9923690407bea0488eb15bd91b99ce71438dae106",
  /** sig.nr::test_parity_with_sdk_risk_signed_payload_hash (RISK_SCORE_SIGNED). */
  riskSignedPayloadHash: "0x237db3dd775fcc4721519a93dbab793d4971ddba8ed977495de3d4ea88088007",
  /** multi_sig.nr::test_parity_with_sdk_slot_payload_hash. */
  slotPayloadHash: "0x2fb6d465edad72085a6d9cdd0fa2bba97c6f946e55762c0d53d96abe5d8e547f",
  /** sig.nr::test_parity_with_sdk_signer_pubkey_hash (fixture x = 0x00..1F, y = 0x40..5F). */
  signerPubkeyHash: "0x058715a847c033508c9f675ad51831993ea45169b097bd064942295ee24e4f19",
  /** EIP712CredentialRootParity.t.sol digest for `credentialRootFixture`. */
  credentialRootDigest: "0x82109ef42010d7a55f19c7b22fb75d1ebf990ec91663fc8c7fa9dd13ead2b3dd",
} as const;

/** Inputs shared by the sig.nr parity tests; only the proof type's domain differs. */
export const SIGNED_FIXTURE = {
  chainId: 1n,
  oracleAddress: 0xabcd1234n,
  providerSetHash: 0xdeadn,
  signals: [10n, 20n, 30n, 0n, 0n, 0n, 0n, 0n],
  weights: [50n, 30n, 20n, 0n, 0n, 0n, 0n, 0n],
  timestamp: 1700000000n,
  submitter: 0xcafen,
};

/** multi_sig.nr::test_parity_with_sdk_slot_payload_hash inputs. */
export const SLOT_FIXTURE = {
  ...SIGNED_FIXTURE,
  slotIndex: 0,
  jurisdictionId: 0,
  configHash: 0xbeefn,
};

/** EIP712CredentialRootParity.t.sol inputs (foundry chain 31337). */
export const CREDENTIAL_ROOT_FIXTURE = {
  chainId: 31337n,
  oracleAddress: "0x1234567890123456789012345678901234567890" as const,
  providerId: 42n,
  root: "0xabcdefabcdefabcdefabcdefabcdefabcdefabcdefabcdefabcdefabcdefabcd" as const,
  cid: "ipfs://Qm-test",
  notBefore: 1700000000n,
  notAfter: 1700003600n,
};
