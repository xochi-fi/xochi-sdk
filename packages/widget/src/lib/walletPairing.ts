interface PairingProvider {
  on(event: "display_uri", listener: (uri: string) => void): void;
  removeListener(event: "display_uri", listener: (uri: string) => void): void;
}

function isPairingProvider(value: unknown): value is PairingProvider {
  return (
    typeof value === "object" &&
    value !== null &&
    "on" in value &&
    typeof value.on === "function" &&
    "removeListener" in value &&
    typeof value.removeListener === "function"
  );
}

// WalletConnect emits one untagged URI before awaiting approval. A second
// request can share the provider once that event has arrived, even while the
// first approval is pending. Until then don't risk showing the wrong URI.
const preparing = new WeakSet<PairingProvider>();

export async function pairWallet<T>(
  provider: unknown,
  signal: AbortSignal,
  onUri: (uri: string) => void,
  connect: () => Promise<T>,
) {
  if (signal.aborted || !isPairingProvider(provider) || preparing.has(provider)) {
    throw new Error("Connection failed. Try again.");
  }

  // wagmi keeps forwarding events through the first row's emitter until
  // success. Listen directly, before connect(), for this request only.
  let listening = true;
  const finish = () => {
    if (!listening) return;
    listening = false;
    preparing.delete(provider);
    signal.removeEventListener("abort", cancel);
    provider.removeListener("display_uri", signal.aborted ? finish : display);
  };
  const display = (uri: string) => {
    if (!listening || signal.aborted || typeof uri !== "string") return;
    finish();
    onUri(uri);
  };
  const cancel = () => {
    // Back and Close cannot cancel the underlying request. Drop the UI
    // callback immediately and drain only its outstanding, untagged event.
    provider.removeListener("display_uri", display);
    provider.on("display_uri", finish);
  };
  preparing.add(provider);
  try {
    provider.on("display_uri", display);
    signal.addEventListener("abort", cancel, { once: true });
    return await connect();
  } finally {
    finish();
  }
}
