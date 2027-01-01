import "../index.css";
// Browser entry for the mounted Trade layout tests. Only quote requests go
// through Playwright so a retry can be held pending at the wire boundary.
import { encodeAbiParameters, parseAbiParameters } from "viem";
import { configureWidget } from "../config.js";
import { Trade } from "../pages/Trade.js";
import { FULL_LOOK } from "../pages/trade/embedParams.js";
import { apiStub, makeTestConfig, renderTrade } from "../pages/trade/harness.js";

async function mount() {
  configureWidget({
    apiUrl: location.origin,
    depositAttestationSigner: "",
    deployment: "staging",
    look: "classic",
  });
  const local = window.fetch;
  const stub = apiStub({});
  window.fetch = (input, init) =>
    String(input).includes("/api/intent/quote") ? local(input, init) : stub(input, init);
  // Public clients copy request when mounted. Install the resolver first.
  const config = makeTestConfig(150_000_000n);
  const address = "0x2222222222222222222222222222222222222222";
  for (const chain of config.chains) {
    const client = config.getClient({ chainId: chain.id });
    client.request = new Proxy(client.request, {
      apply(request, context, args) {
        const [call] = args;
        const target = call.method === "eth_call" ? call.params[0].to?.toLowerCase() : undefined;
        if (target === "0x64969fb44091a7e5fa1213d30d7a7e8488edf693") {
          return Promise.resolve(
            encodeAbiParameters(parseAbiParameters("bytes, address"), [
              encodeAbiParameters(parseAbiParameters("address"), [address]),
              address,
            ]),
          );
        }
        return Reflect.apply(request, context, args);
      },
    });
  }
  const hostConnection = new URLSearchParams(location.search).has("host")
    ? {
        walletUi: () => "host" as const,
        requestConnect: () => undefined,
        onWalletUi: () => () => undefined,
      }
    : undefined;
  await renderTrade(<Trade look={FULL_LOOK} hostConnection={hostConnection} />, {
    config,
    connected: true,
    walletChainId: 8453,
  });
  document.body.dataset.ready = "true";
}
void mount();
