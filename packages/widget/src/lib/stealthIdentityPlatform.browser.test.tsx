import { chromium } from "playwright";
import { expect, it } from "vitest";

const FIXTURE = "https://stealth-fixture.xochi.fi";
const OTHER = "https://stealth-other.xochi.fi";
const CSP =
  "script-src 'self'; require-trusted-types-for 'script'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'";

const available = await chromium.launch().then(
  async (browser) => {
    await browser.close();
    return true;
  },
  () => false,
);
if (!available && process.env.CI) throw new Error("Playwright's Chromium is required in CI");

it.runIf(available)(
  "checks native Chromium PRF, origin-bound locks, iframe restrictions and CSP on synthetic origins",
  async () => {
    const browser = await chromium.launch();
    try {
      const context = await browser.newContext();
      // Every request is fulfilled or blocked locally. No real RP or wallet is contacted.
      await context.route("**/*", async (route) => {
        const url = new URL(route.request().url());
        if (url.origin === OTHER && url.pathname === "/embed") {
          await route.fulfill({
            contentType: "text/html",
            body: `<iframe src="${FIXTURE}/" allow="publickey-credentials-create; publickey-credentials-get"></iframe>`,
          });
        } else if (url.origin === FIXTURE) {
          const denied = url.pathname === "/denied";
          await route.fulfill({
            contentType: "text/html",
            headers: {
              "content-security-policy": CSP,
              ...(denied && {
                "permissions-policy":
                  "publickey-credentials-create=(), publickey-credentials-get=()",
              }),
            },
            body: "<title>Stealth fixture</title><script>window.inlineRan = true</script>",
          });
        } else {
          await route.abort();
        }
      });
      const first = await context.newPage();
      await first.goto(FIXTURE);
      const cdp = await context.newCDPSession(first);
      await cdp.send("WebAuthn.enable");
      await cdp.send("WebAuthn.addVirtualAuthenticator", {
        options: {
          protocol: "ctap2",
          ctap2Version: "ctap2_1",
          transport: "internal",
          hasResidentKey: true,
          hasUserVerification: true,
          isUserVerified: true,
          automaticPresenceSimulation: true,
          hasPrf: true,
        },
      });

      const inspected = await first.evaluate(async () => {
        const input = new Uint8Array(32).fill(42);
        const created = (await navigator.credentials.create({
          publicKey: {
            rp: { id: "xochi.fi", name: "Synthetic Stealth" },
            user: { id: new Uint8Array([1]), name: "fixture", displayName: "Fixture" },
            challenge: crypto.getRandomValues(new Uint8Array(32)),
            pubKeyCredParams: [{ type: "public-key", alg: -7 }],
            authenticatorSelection: { residentKey: "required", userVerification: "required" },
            extensions: { prf: { eval: { first: input } } },
          },
        })) as PublicKeyCredential;
        const evaluate = async () => {
          const assertion = (await navigator.credentials.get({
            publicKey: {
              rpId: "xochi.fi",
              challenge: crypto.getRandomValues(new Uint8Array(32)),
              allowCredentials: [{ id: created.rawId, type: "public-key" }],
              userVerification: "required",
              extensions: { prf: { eval: { first: input } } },
            },
          })) as PublicKeyCredential;
          return [
            ...new Uint8Array(
              assertion.getClientExtensionResults().prf!.results!.first as ArrayBuffer,
            ),
          ];
        };
        const a = await evaluate();
        const b = await evaluate();
        void navigator.locks.request("synthetic-stealth", () => new Promise<void>(() => {}));
        return {
          secure: window.isSecureContext,
          length: a.length,
          stable: a.every((byte, index) => byte === b[index]),
          inlineRan: "inlineRan" in window,
        };
      });
      expect(inspected).toEqual({ secure: true, length: 32, stable: true, inlineRan: false });

      const second = await context.newPage();
      await second.goto(`${FIXTURE}/denied`);
      expect(
        await second.evaluate(() =>
          navigator.locks.request("synthetic-stealth", { ifAvailable: true }, (lock) => !!lock),
        ),
      ).toBe(false);
      const allowed = await second.evaluate(() => {
        const doc = document as Document & {
          featurePolicy: { allowsFeature(name: string): boolean };
        };
        return ["publickey-credentials-create", "publickey-credentials-get"].map((feature) =>
          doc.featurePolicy.allowsFeature(feature),
        );
      });
      expect(allowed).toEqual([false, false]);

      const parent = await context.newPage();
      const deniedFrame = parent.waitForEvent("console", {
        predicate: (message) => message.text().includes("frame-ancestors"),
      });
      await parent.goto(`${OTHER}/embed`);
      expect((await deniedFrame).text()).toContain("frame-ancestors");
      expect(
        await parent.evaluate(() =>
          navigator.locks.request("synthetic-stealth", { ifAvailable: true }, (lock) => !!lock),
        ),
      ).toBe(true);
    } finally {
      await browser.close();
    }
  },
);
