/**
 * src/test/noNetwork.ts, loaded for every unit test: a request to any host
 * but loopback is refused without touching undici, so no connection work can
 * land on a test's fake clock.
 */

import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
  vi.useRealTimers();
});

it("refuses a remote request without scheduling anything on the clock", async () => {
  vi.useFakeTimers();
  await expect(fetch("https://api.web3modal.org/appkit/v1/project-limits")).rejects.toThrow(
    /unit tests have no network: https:\/\/api\.web3modal\.org/,
  );
  await expect(fetch(new Request("https://api.xochi.fi/api/capabilities"))).rejects.toThrow(
    /no network/,
  );
  expect(vi.getTimerCount()).toBe(0);
});

it("keeps loopback reachable for tests that start their own server", async () => {
  const server = createServer((_req, res) => res.end("ok"));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const { port } = server.address() as AddressInfo;
    expect(await (await fetch(`http://127.0.0.1:${String(port)}/`)).text()).toBe("ok");
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

it("leaves a test free to stub fetch", async () => {
  vi.stubGlobal("fetch", async () => new Response("stubbed"));
  try {
    expect(await (await fetch("https://api.xochi.fi/x")).text()).toBe("stubbed");
  } finally {
    vi.unstubAllGlobals();
  }
  await expect(fetch("https://api.xochi.fi/x")).rejects.toThrow(/no network/);
});
