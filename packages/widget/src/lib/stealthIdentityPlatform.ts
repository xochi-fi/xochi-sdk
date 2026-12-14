import { PASSKEY_RP_ID } from "@xochi/signer";

export type StealthEnrollmentBlocker = "secureContext" | "rpId" | "frame" | "credentials" | "locks";

interface EnrollmentPlatform {
  secure: boolean;
  hostname: string;
  topLevel: boolean;
  credentials: boolean;
  webCrypto: boolean;
  locks: boolean;
  allows?: (feature: string) => boolean;
}

/** Preflight for creation and rewrapping. Only a ceremony can confirm authenticator PRF. */
export function stealthEnrollmentBlocker(
  platform: EnrollmentPlatform,
): StealthEnrollmentBlocker | null {
  if (!platform.secure || !platform.webCrypto) return "secureContext";
  if (platform.hostname !== PASSKEY_RP_ID) {
    return "rpId";
  }
  // The trusted passkey surface requires frame-ancestors 'none'. Any future embed
  // needs separate review, even if its browser delegates both ceremony permissions.
  if (!platform.topLevel) return "frame";
  if (
    !platform.credentials ||
    platform.allows?.("publickey-credentials-create") === false ||
    platform.allows?.("publickey-credentials-get") === false
  ) {
    return "credentials";
  }
  return platform.locks ? null : "locks";
}

export function browserStealthEnrollmentBlocker(): StealthEnrollmentBlocker | null {
  if (window.top !== window) return "frame";
  if (window.location.origin !== `https://${PASSKEY_RP_ID}`) return "rpId";
  const policies = document as Document & {
    permissionsPolicy?: { allowsFeature(feature: string): boolean };
    featurePolicy?: { allowsFeature(feature: string): boolean };
  };
  const policy = policies.permissionsPolicy ?? policies.featurePolicy;
  return stealthEnrollmentBlocker({
    secure: window.isSecureContext,
    hostname: window.location.hostname,
    topLevel: true,
    credentials:
      typeof PublicKeyCredential !== "undefined" &&
      typeof navigator.credentials?.create === "function" &&
      typeof navigator.credentials?.get === "function",
    webCrypto: !!globalThis.crypto?.subtle,
    locks: typeof navigator.locks?.request === "function",
    allows: policy ? (feature) => policy.allowsFeature(feature) : undefined,
  });
}
