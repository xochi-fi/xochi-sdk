import type {
  RampAvailability,
  RampErrorCode,
  RampIntent,
  RampOffer,
  RampMoney,
  RampSettlement,
} from "@xochi/client";
/** Widget-owned request sent to the Peer V3 best-by-platform read. */
export interface PeerBestQuoteRequest {
  fiatCurrency: string;
  user: string;
  recipient: string;
  destinationChainId: number;
  destinationToken: string;
  escrowAddresses: string[];
  amount: string;
  isExactFiat: boolean;
  mode: "eligible";
  quotePreference: "EXCLUSIVE_BUYER_TEE";
}

/** Widget-owned request for a quote on a selected payment rail. */
export interface PeerQuoteRequest extends PeerBestQuoteRequest {
  paymentPlatforms: string[];
  quotesToReturn: number;
  includeNearbyQuotes: boolean;
}

/** Read-only ports in the trusted widget runtime. Never bridge these callbacks or their input/output. */
export interface PeerDiscoveryReads {
  bestByPlatform(request: PeerBestQuoteRequest, signal?: AbortSignal): Promise<unknown>;
  quote(request: PeerQuoteRequest, signal?: AbortSignal): Promise<unknown>;
  /** S5 supplies authoritative live protocol bounds/rate and seller status; no static defaults. */
  makerEvidence?(
    intent: RampIntent,
    rail: string,
    user?: string,
    signal?: AbortSignal,
  ): Promise<unknown>;
}
export interface PeerDiscoveryOptions {
  signal?: AbortSignal;
  environment?: "production" | "preproduction" | "staging";
  /** Public connected wallet, never a signer or credential. Defaults to the intent recipient. */
  user?: string;
  reads?: PeerDiscoveryReads;
  now?: () => number;
  /** Host narrowing of checkout readiness only; false never overrides mobile detection. Quotes are read either way. */
  mobileWeb?: boolean;
}
/** Allowlisted economics from the same fresh live observation as the offer. */
export interface PeerOfferEstimate {
  offerId: string;
  pay: RampMoney;
  receive: RampMoney;
  fees: readonly { code: string; money: RampMoney }[];
  observedAt: string;
  validUntil: string;
}
/** What an offer paid when read, account set up or not. Shown, never confirmed. */
export type PeerIndicativePayout = Pick<PeerOfferEstimate, "offerId" | "receive">;
export interface PeerDiscoveryResult {
  /** Available offers only: what may be reviewed. */
  estimates: PeerOfferEstimate[];
  /** Cash out: offers whose terms held when read, those waiting for account setup included. */
  indicative?: PeerIndicativePayout[];
  offers: RampOffer[];
  availability: RampAvailability;
  code?: RampErrorCode;
  /** Expiry of the authoritative Buy discovery status, in Unix milliseconds. */
  offerStatusUntil?: number;
}
/** The least and the most USDC (atomic) an app takes in one cash-out; no `maximum`, no most. */
export interface MakerLimits {
  minimum: string;
  maximum?: string;
}
export interface PeerConfiguration {
  settlement: RampSettlement;
  orchestrator: string;
  escrow: string;
  rails: Readonly<Record<string, { paymentMethodHash: string; currencies?: readonly string[] }>>;
}
