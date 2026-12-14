import { describe, expect, it } from "vitest";
import { stealthEnrollmentBlocker } from "./stealthIdentityPlatform.js";
import { matchesSavedStealthBackup } from "../components/StealthIdentityControls.js";

const supported = {
  secure: true,
  hostname: "xochi.fi",
  topLevel: true,
  credentials: true,
  webCrypto: true,
  locks: true,
};

describe("Stealth enrollment preflight", () => {
  it.each([
    [{ secure: false }, "secureContext"],
    [{ webCrypto: false }, "secureContext"],
    [{ hostname: "notxochi.fi" }, "rpId"],
    [{ hostname: "app.xochi.fi" }, "rpId"],
    [{ hostname: "xochi.fi.invalid" }, "rpId"],
    [{ topLevel: false, allows: () => true }, "frame"],
    [{ credentials: false }, "credentials"],
    [{ allows: (feature: string) => feature !== "publickey-credentials-create" }, "credentials"],
    [{ allows: (feature: string) => feature !== "publickey-credentials-get" }, "credentials"],
    [{ locks: false }, "locks"],
    [{}, null],
  ] as const)("checks platform snapshot %#", (override, result) => {
    expect(stealthEnrollmentBlocker({ ...supported, ...override })).toBe(result);
  });

  it("requires the exact file and complete code before acknowledging the backup", () => {
    const handoff = { backup: '{"synthetic":true}', recoveryCode: "TEST-CODE" };
    expect(matchesSavedStealthBackup(handoff, handoff.backup, "test code")).toBe(true);
    expect(matchesSavedStealthBackup(handoff, handoff.backup, "TEST")).toBe(false);
    expect(matchesSavedStealthBackup(handoff, "", handoff.recoveryCode)).toBe(false);
  });
});
