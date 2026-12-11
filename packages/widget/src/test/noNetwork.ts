/**
 * Unit-test setup (vitest.config.ts `setupFiles`): no request leaves the machine.
 *
 * Importing `src/wagmi.ts` builds the wagmi config, whose wallet SDKs may
 * reach the network at import (Reown AppKit did, fetching its project limits
 * from api.web3modal.org, until `WALLETCONNECT_QR_WALLET_ID` stopped building
 * it). Such a response lands at a time the test does not control; when it
 * lands while a test has fake timers installed, undici queues its connection
 * resume with `setImmediate`, which the fake clock captures as
 * a pending timer (`vi.getTimerCount()` 1 instead of 0). A test that needs a
 * response stubs `fetch` itself; loopback stays reachable for tests that start
 * their own local server.
 */

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);
const realFetch = globalThis.fetch.bind(globalThis);

function requestUrl(input: RequestInfo | URL): URL | null {
  const href = input instanceof Request ? input.url : String(input);
  return URL.canParse(href) ? new URL(href) : null;
}

globalThis.fetch = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  const url = requestUrl(input);
  if (url !== null && LOOPBACK_HOSTS.has(url.hostname)) return realFetch(input, init);
  return Promise.reject(
    new TypeError(`unit tests have no network: ${url?.origin ?? String(input)} (stub fetch)`),
  );
};
