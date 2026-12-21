/**
 * Sign-In-With-Wallet session (client).
 *
 * Wallet-scoped reads (history, settlements, stealth meta-address, ...) now
 * require a JWT that proves ownership of the wallet. The pseudonymous passkey
 * JWT cannot -- so a connected wallet signs a server-issued challenge once and
 * receives a wallet-bound token. That token is preferred over the passkey token
 * for all authenticated API calls (see getActiveToken in authFetch.ts).
 *
 *   POST /api/auth/wallet/challenge { wallet, chain_id, origin } -> { message, nonce }
 *   -> check `message` is the EIP-4361 sign-in we asked for, wallet signs it
 *   POST /api/auth/wallet/verify    { nonce, signature } -> { token, wallet }
 *
 * The message is EIP-4361 (Sign-In with Ethereum): its domain and URI are the
 * origin of the page the wallet is connected to, so the wallet can warn when
 * that is not the page asking. The server issues it only for a first-party
 * origin; a wallet relayed by a third-party host is refused before any request
 * (`useWalletSession`). That warning protects against a lookalike site only
 * once the Worker stops issuing its legacy plain-text form (xochi#1016): until
 * then such a site can ask its own backend for the legacy form instead.
 *
 * The session is bound to a specific wallet; if the connected wallet changes we
 * clear it so a stale token can never be sent for a different wallet's data.
 */

import { createRelayProofFetch } from "@xochi/client";
import { isAddressEqual } from "viem";
import { parseSiweMessage, validateSiweMessage } from "viem/siwe";
import { STORAGE_KEYS } from "../constants.js";
import { AUTH_API_URL } from "../config.js";

const WALLET_SESSION_KEY = STORAGE_KEYS.walletSession;
let signInTransport:
  | {
      apiUrl: string;
      fetch: ReturnType<typeof createRelayProofFetch>;
    }
  | undefined;

function walletSignInTransport(): ReturnType<typeof createRelayProofFetch> {
  if (signInTransport?.apiUrl !== AUTH_API_URL) {
    signInTransport = {
      apiUrl: AUTH_API_URL,
      fetch: createRelayProofFetch((input, init) => globalThis.fetch(input, init), AUTH_API_URL),
    };
  }
  return signInTransport.fetch;
}

let walletSessionGeneration = 0;
const listeners = new Set<() => void>();

/** In-memory authority epoch; never persisted with the session. */
export const getWalletSessionGeneration = (): number => walletSessionGeneration;

/** Subscribe to local sign-in/logout authority changes. */
export const subscribeWalletSession = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

const notifySessionChanged = (): void => {
  walletSessionGeneration += 1;
  listeners.forEach((listener) => listener());
};

interface WalletSession {
  token: string;
  wallet: string; // lowercased
}

const read = (): WalletSession | null => {
  const raw = sessionStorage.getItem(WALLET_SESSION_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as WalletSession;
    if (typeof parsed.token === "string" && typeof parsed.wallet === "string") return parsed;
    return null;
  } catch {
    return null;
  }
};

/** The active wallet-bound JWT, if any. */
export const getWalletToken = (): string | null => read()?.token ?? null;

/** The wallet the active session is bound to (lowercased), if any. */
export const getWalletSessionAddress = (): string | null => read()?.wallet ?? null;

export const clearWalletSession = (): void => {
  sessionStorage.removeItem(WALLET_SESSION_KEY);
  notifySessionChanged();
};

/** True when a session exists for exactly this wallet. */
export const hasWalletSession = (wallet: string): boolean => {
  const s = read();
  return !!s && s.wallet === wallet.toLowerCase();
};

type SignMessage = (args: { message: string }) => Promise<string>;

/** What the sign-in is for: the wallet's chain and the origin of the page it is connected to. */
export interface SignInContext {
  chainId: number;
  origin: string;
}

const MISMATCH = "Sign-in message does not match this site";

/**
 * LEGACY: the pre-EIP-4361 message an older Worker issues (it ignores
 * `chain_id`), pinned line by line so the fallback signs only that layout for
 * this wallet and nonce. Remove it with the Worker's legacy form (xochi#1016)
 * as soon as this release and the xochi.fi Claim page client are deployed, by
 * 2027-01-31 at the latest: the "legacy sign-in removal deadline" test in
 * walletSession.test.ts fails after that while this branch still exists.
 */
const isLegacySignInMessage = (message: string, wallet: string, nonce: string): boolean => {
  const lines = message.split("\n");
  return (
    lines.length === 7 &&
    lines[0] === "xochi.fi wants you to sign in with your Ethereum account:" &&
    lines[1] === wallet &&
    lines[2] === "" &&
    lines[3] === "Sign in to Xochi. This request will not trigger a transaction or cost gas." &&
    lines[4] === "" &&
    lines[5] === `Nonce: ${nonce}` &&
    (lines[6] ?? "").startsWith("Issued At: ")
  );
};

/**
 * Throws unless `message` is the sign-in this client asked for: an EIP-4361
 * message for this wallet, chain, nonce and origin (as Domain and URI),
 * version 1, with an Expiration Time that has not passed, or (LEGACY) the
 * exact pre-EIP-4361 layout for this wallet and nonce.
 */
export const checkSignInMessage = (
  message: string,
  expected: { wallet: string; nonce: string } & SignInContext,
  now: Date = new Date(),
): void => {
  const parsed = parseSiweMessage(message);
  if (parsed.version === undefined) {
    if (isLegacySignInMessage(message, expected.wallet.toLowerCase(), expected.nonce)) return;
    throw new Error(MISMATCH);
  }
  let origin: URL;
  try {
    origin = new URL(expected.origin);
  } catch {
    throw new Error("Sign-in origin is not a URL");
  }
  // `parseSiweMessage` types `version` as "1" but captures any text after
  // "Version: ", so it is compared here at runtime, read as a plain string.
  const version: string | undefined = parsed.version;
  const matches =
    version === "1" &&
    // Required: an EIP-4361 message without an Expiration Time never expires,
    // and `validateSiweMessage` checks expiry only when the field is present.
    parsed.expirationTime !== undefined &&
    parsed.uri === origin.origin &&
    parsed.domain === origin.host &&
    parsed.chainId === expected.chainId &&
    parsed.address !== undefined &&
    isAddressEqual(parsed.address, expected.wallet as `0x${string}`) &&
    validateSiweMessage({ message: parsed, nonce: expected.nonce, time: now });
  if (!matches) throw new Error(MISMATCH);
};

/**
 * Ensure a wallet-bound session exists for `wallet`, signing in if absent or
 * bound to a different wallet. Returns the token. Throws if the user rejects the
 * signature or the server rejects the proof -- callers surface a retry. The
 * caller's authority predicate also cancels work without clearing shared sessions.
 */
export const ensureWalletSession = async (
  wallet: string,
  signMessage: SignMessage,
  isCurrent: () => boolean,
  context: SignInContext,
): Promise<string> => {
  if (!isCurrent()) throw new Error("Wallet session changed during sign-in");
  const lower = wallet.toLowerCase();
  const existing = read();
  if (existing && existing.wallet === lower) return existing.token;
  if (existing) clearWalletSession();
  const generation = getWalletSessionGeneration();
  const assertCurrent = (): void => {
    if (getWalletSessionGeneration() !== generation || !isCurrent()) {
      throw new Error("Wallet session changed during sign-in");
    }
  };

  const apiUrl = AUTH_API_URL;
  const fetchSignIn = walletSignInTransport();
  const checkSignInAuthority = () => {
    assertCurrent();
    if (AUTH_API_URL !== apiUrl) throw new Error("Wallet sign-in endpoint changed");
  };
  const challengeRes = await fetchSignIn(
    `${apiUrl}/api/auth/wallet/challenge`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ wallet: lower, chain_id: context.chainId, origin: context.origin }),
    },
    checkSignInAuthority,
  );
  checkSignInAuthority();
  if (!challengeRes.ok) {
    throw new Error(`Wallet challenge failed (${challengeRes.status})`);
  }
  const { message, nonce } = (await challengeRes.json()) as { message: string; nonce: string };
  checkSignInAuthority();
  checkSignInMessage(message, { wallet: lower, nonce, ...context });

  const signature = await signMessage({ message });
  checkSignInAuthority();

  const verifyRes = await fetchSignIn(
    `${apiUrl}/api/auth/wallet/verify`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ nonce, signature }),
    },
    checkSignInAuthority,
  );
  checkSignInAuthority();
  if (!verifyRes.ok) {
    throw new Error(`Wallet verification failed (${verifyRes.status})`);
  }
  const result = (await verifyRes.json()) as { token: string; wallet: string };
  checkSignInAuthority();
  if (typeof result.wallet !== "string" || result.wallet.toLowerCase() !== lower) {
    throw new Error("Wallet verification answered for a different wallet");
  }
  const session: WalletSession = { token: result.token, wallet: lower };
  sessionStorage.setItem(WALLET_SESSION_KEY, JSON.stringify(session));
  notifySessionChanged();
  return session.token;
};
