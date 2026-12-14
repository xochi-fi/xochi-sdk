/**
 * The look setting (`look.ts`, `WidgetSettings.look`): honoured only in a
 * staging build, classic otherwise; an unknown value fails configuration.
 * The rendered side: pages/trade/candidateDLook.test.tsx and
 * classicLook.test.tsx.
 */

import { describe, expect, it, vi } from "vitest";
import { resolveEmbedPresentations, resolveEmbedWidgetLook, resolveWidgetLook } from "./look.js";

const BASE = {
  apiUrl: "https://api.example.test",
  solverPin: { erc3009Allowlist: [], permit2Allowlist: [], requirePin: true },
  depositAttestationSigner: "",
};

describe("resolveWidgetLook", () => {
  it("is classic unless asked, and candidate-d only in staging", () => {
    expect(resolveWidgetLook(undefined, { staging: true })).toBe("classic");
    expect(resolveWidgetLook("classic", { staging: true })).toBe("classic");
    expect(resolveWidgetLook("candidate-d", { staging: true })).toBe("candidate-d");
    expect(resolveWidgetLook("candidate-d", { staging: false })).toBe("classic");
  });

  it.each(["candidate-e", "Candidate-D", "", null, 1, {}])("refuses %j", (look) => {
    expect(() => resolveWidgetLook(look, { staging: true })).toThrow("Invalid widget look");
    expect(() => resolveWidgetLook(look, { staging: false })).toThrow("Invalid widget look");
  });
});

describe("per-frame presentation", () => {
  it("requires both the typed request and the deployment allowlist", () => {
    expect(
      resolveEmbedWidgetLook("candidate-d", {
        allowed: [],
        defaultLook: "classic",
      }),
    ).toBe("classic");
    expect(
      resolveEmbedWidgetLook(undefined, {
        allowed: ["candidate-d"],
        defaultLook: "classic",
      }),
    ).toBe("classic");
    expect(
      resolveEmbedWidgetLook("candidate-d", {
        allowed: ["candidate-d"],
        defaultLook: "classic",
      }),
    ).toBe("candidate-d");
  });

  it("validates and freezes the closed deployment allowlist", () => {
    expect(resolveEmbedPresentations(undefined)).toEqual([]);
    const allowed = resolveEmbedPresentations(["candidate-d"]);
    expect(allowed).toEqual(["candidate-d"]);
    expect(Object.isFrozen(allowed)).toBe(true);
    for (const bad of [[], ["classic"], ["candidate-d", "candidate-d"], "candidate-d"])
      expect(() => resolveEmbedPresentations(bad)).toThrow("Invalid embed presentation allowlist");
  });
});

describe("configureWidget look gate", () => {
  it.each([
    { peerEnvironment: undefined, look: "classic" },
    { peerEnvironment: "production", look: "classic" },
    { peerEnvironment: "preproduction", look: "classic" },
    { peerEnvironment: "staging", look: "candidate-d" },
  ] as const)(
    "honours candidate-d only in a staging build ($peerEnvironment)",
    async ({ peerEnvironment, look }) => {
      vi.resetModules();
      const config = await import("./config.js");
      expect(config.WIDGET_LOOK).toBe("classic");
      config.configureWidget({
        ...BASE,
        ...(peerEnvironment === undefined ? {} : { peerEnvironment }),
        look: "candidate-d",
      });
      expect(config.WIDGET_LOOK).toBe(look);
    },
  );

  it("fails configuration closed on an unknown look", async () => {
    vi.resetModules();
    const config = await import("./config.js");
    expect(() =>
      config.configureWidget({ ...BASE, peerEnvironment: "staging", look: "x" as never }),
    ).toThrow("Invalid widget look");
  });

  it("admits Candidate D per frame without changing production services", async () => {
    vi.resetModules();
    const config = await import("./config.js");
    config.configureWidget({
      ...BASE,
      apiUrl: "https://api.production.test",
      authApiUrl: "https://auth.production.test",
      peerEnvironment: "production",
      embedPresentations: ["candidate-d"],
    });
    expect(config.WIDGET_LOOK).toBe("classic");
    expect(config.EMBED_PRESENTATIONS).toEqual(["candidate-d"]);
    expect(config.PEER_ENVIRONMENT).toBe("production");
    expect(config.API_URL).toBe("https://api.production.test");
    expect(config.AUTH_API_URL).toBe("https://auth.production.test");
  });

  it("fails configuration closed on an invalid presentation allowlist", async () => {
    vi.resetModules();
    const config = await import("./config.js");
    expect(() =>
      config.configureWidget({ ...BASE, embedPresentations: ["classic" as never] }),
    ).toThrow("Invalid embed presentation allowlist");
  });
});
