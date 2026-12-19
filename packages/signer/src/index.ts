// Public library entry point -- a pure, side-effect-free re-export barrel of
// network-free EIP-712 / stealth signing primitives. No HTTP, no CLI.

export * from "./types";
export * from "./signing";
export * from "./xochi-signing";
export * from "./stealth";
export * from "./stealth-receive";
export * from "./stealth-identity";
export * from "./stealth-seed-store";
export * from "./stealth-sweep";
export * from "./erc4337";
export * from "./escrow";
export * from "./canton";
export * from "./xsp";
export * from "./shielded";
export * from "./shielded-recipient";
export * from "./shielded-recipient-acks";
export * from "./shielded-oxide";
export * from "./shielded-readiness";
export * from "./passkey-recipient";
export * from "./permit2";
export * from "./intent-verify";
export * from "./long-tail";
export * from "./claim-verify";
export * from "./deposit-verify";
export * from "./capabilities";
export { sameAddressish, sameNumeric } from "./compare";
export { parseUint, type UintLike } from "./uint";

export * from "./payout";
