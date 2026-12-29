import type { LongTailSellerPins } from "@xochi/signer";
import {
  longTailSellerPinsFor,
  TRUSTED_LONG_TAIL_SELLERS,
  trustedLongTailSellerPins,
} from "./shared/longTailSellers.js";

/** A host's long-tail seller configuration (`MachineConfig`, `RouteModelOptions`). */
export interface LongTailSellerConfig {
  longTailSellers?: LongTailSellerPins | undefined;
  longTailDeployment?: string | undefined;
}

/**
 * Host seller pins narrowed to the shipped allowlist for the host's venue
 * deployment; a host can drop windows, never add one, and a deployment it does
 * not name (or one not listed) trusts nobody.
 */
export function sellerPins(config: LongTailSellerConfig): LongTailSellerPins {
  return trustedLongTailSellerPins(
    config.longTailSellers,
    longTailSellerPinsFor(config.longTailDeployment, "riddler", TRUSTED_LONG_TAIL_SELLERS),
  );
}
