/**
 * What the credential panel says when proving or sending fails: a plain
 * reason and what to do, never viem's first line. viem's messages put the
 * reason on a later line ("The contract function "submitCompliance" reverted
 * with the following reason:" and then the reason, or nothing), so the first
 * line alone can say nothing at all.
 *
 * The error and every `cause` under it are read: a wallet's refusal, missing
 * gas and a contract revert are recognised wherever viem nested them.
 */

interface Layer {
  name: string;
  code: unknown;
  shortMessage: string;
  message: string;
  details: string;
  reason: string;
  errorName: string;
  hash: string;
}

const text = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

/** The error, then each `cause` under it (a cycle ends the walk). */
function layers(error: unknown): Layer[] {
  const out: Layer[] = [];
  const seen = new Set<unknown>();
  let current: unknown = error;
  while (current !== null && current !== undefined && !seen.has(current)) {
    seen.add(current);
    if (typeof current !== "object") {
      out.push({
        name: "",
        code: undefined,
        shortMessage: "",
        message: text(String(current)),
        details: "",
        reason: "",
        errorName: "",
        hash: "",
      });
      break;
    }
    const layer = current as Record<string, unknown>;
    const data = layer.data as Record<string, unknown> | undefined;
    out.push({
      name: text(layer.name),
      code: layer.code,
      shortMessage: text(layer.shortMessage),
      message: text(layer.message),
      details: text(layer.details),
      reason: text(layer.reason),
      errorName: text(layer.errorName) || text(data?.errorName),
      hash: text(layer.hash),
    });
    current = layer.cause;
  }
  return out;
}

/** The first line that says something: not empty, and not a lead-in ending in ":". */
function firstStatement(message: string): string | null {
  for (const raw of message.split("\n")) {
    const line = raw.trim();
    if (line === "" || line.endsWith(":")) continue;
    if (/^(Request Arguments|Contract Call|Details|Version|Docs):?/.test(line)) break;
    return line;
  }
  return null;
}

/** One sentence, ending in a stop, with no en or em dash (viem writes them). */
const sentence = (line: string): string => {
  const plain = line.replace(/\s*[\u2013\u2014]\s*/g, " - ");
  return /[.!?]$/.test(plain) ? plain : `${plain}.`;
};

/**
 * A node's words for a sender without the ETH a transaction needs (geth,
 * anvil): theirs, not a contract's own revert reason. Geth and anvil also cap
 * a gas estimate at what the balance buys, so a zero cap is no ETH.
 */
const NODE_NO_FUNDS =
  /insufficient funds for (gas|intrinsic|transfer)|total cost .* exceeds the balance|exceeds allowance:? \(?0\b/i;

/** `0x249f..9623`: a hash short enough for a sentence. */
const shortHash = (hash: string): string => `${hash.slice(0, 6)}..${hash.slice(-4)}`;

/** The Oracle's refusals (ERC-8262 custom errors) in words; others are spelled out. */
const ORACLE_WORDS: Readonly<Record<string, string>> = {
  ProofAlreadyUsed: "this proof is already recorded",
  SubmitterMismatch: "the proof is for another wallet",
  ProofTimestampStale: "the proof is too old; prove again",
  ProofTimestampInFuture: "the proof is dated ahead of the chain; try again in a minute",
  ProofTimestampNotMonotonic: "a newer proof is already recorded",
  NonCanonicalProof: "the proof is malformed; prove again",
  NonCanonicalPublicInput: "the proof is malformed; prove again",
  InvalidSignerPubkeyHash: "a provider's key is not registered",
  SignerProviderNotInConfig: "a provider is not in the Oracle's set",
  ProviderSetPermanentlyRevoked: "the provider set was withdrawn",
  InsufficientSigners: "too few providers signed",
  BelowJurisdictionMinProviders: "too few providers signed for these rules",
  VersionRevoked: "this proof version was withdrawn",
};

/** `ProofTimestampTooOld` as `proof timestamp too old`. */
const spelled = (name: string): string =>
  name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z])([A-Z][a-z])/g, "$1 $2")
    .toLowerCase();

/**
 * The line after viem's lead-in ("... reverted with the following reason:"),
 * or null when there is none: the reason a revert gave, if any.
 */
function reasonAfterLeadIn(message: string): string | null {
  const lines = message.split("\n").map((line) => line.trim());
  const lead = lines.findIndex((line) => line.endsWith(":") && /reason/i.test(line));
  if (lead < 0) return null;
  for (const line of lines.slice(lead + 1)) {
    if (/^(Request Arguments|Contract Call|Details|Version|Docs):?/.test(line)) return null;
    if (line !== "") return line;
  }
  return null;
}

const refused = (name: string): string =>
  `The Oracle refused the proof: ${sentence(ORACLE_WORDS[name] ?? spelled(name))}`;

/** What the wallet was asked to do when it failed. */
export type WalletAction = "switch" | "sign" | "send";

/**
 * The panel's message for a failed proof, send or read. `network` names the
 * chain the wallet pays gas on and the panel reads from (`Base Sepolia`).
 * `walletAction` is what the wallet was asked to do when it failed: switch to
 * that chain, sign the credential request (before the proof) or send the
 * proof; a wallet's own refusal is worded for that.
 */
export function describeProofError(
  error: unknown,
  network: string,
  walletAction: WalletAction = "send",
): string {
  const all = layers(error);
  const said = all
    .flatMap((layer) => [layer.shortMessage, layer.details, layer.message, layer.reason])
    .join("\n");
  const named = (...names: string[]) => all.some((layer) => names.includes(layer.name));

  // Mined and reverted: on chain already, so never "send again".
  const mined = all.find((layer) => layer.name === "CredentialTxRevertedError");
  if (mined !== undefined) {
    const tx = mined.hash === "" ? "" : ` (tx ${shortHash(mined.hash)})`;
    return `Sent, but it reverted on chain${tx}. Nothing was recorded; prove again.`;
  }
  // `@xochi/sdk` names a revert it could not decode `UnknownRevert`, with
  // viem's text as its message: not the Oracle's reason, so it is read like
  // any other text below (a node's "no funds" first).
  const unknown = all.find((layer) => layer.errorName === "UnknownRevert");
  // The Oracle's own reason, decoded (`@xochi/sdk`'s ERC8262ContractError) or
  // given with the revert: ahead of the funds check, so a reason that merely
  // mentions funds is not read as missing gas.
  const decoded = all.find(
    (layer) =>
      layer.errorName !== "" &&
      layer.errorName !== "UnknownRevert" &&
      layer.name !== "ContractFunctionRevertedError",
  );
  if (decoded !== undefined) return refused(decoded.errorName);
  const reverted = all.find((layer) => layer.name === "ContractFunctionRevertedError");
  if (reverted !== undefined && reverted.errorName !== "") return refused(reverted.errorName);
  if (reverted !== undefined && reverted.reason !== "" && !NODE_NO_FUNDS.test(reverted.reason))
    return `The Oracle refused the proof: ${sentence(reverted.reason)}`;

  if (NODE_NO_FUNDS.test(said)) {
    return `Not enough ETH on ${network} to pay the gas. Add some, then send again.`;
  }
  if (
    all.some((layer) => layer.code === 4001 || layer.code === "4001") ||
    /user (rejected|denied)/i.test(said)
  ) {
    return "You declined in your wallet. Nothing was sent.";
  }
  if (
    named("SwitchChainError", "ChainNotConfiguredError") ||
    all.some((layer) => layer.code === 4902) ||
    /does not match the target chain/i.test(said)
  ) {
    return `Your wallet is on another network. Switch to ${network}, then try again.`;
  }
  // The wallet's own refusals (EIP-1193 4100, 4200, 4900, 4901): not the network's.
  if (all.some((layer) => [4100, 4200, 4900, 4901].includes(Number(layer.code)))) {
    switch (walletAction) {
      case "switch":
        return `Your wallet could not switch to ${network}. Check your wallet, then try again.`;
      case "sign":
        return "Your wallet could not sign. Check your wallet, then try again.";
      case "send":
        return "Your wallet could not send it. Check your wallet, then try again.";
    }
  }
  if (
    named("HttpRequestError", "TimeoutError", "WebSocketRequestError") ||
    /took too long to respond|HTTP request failed/i.test(said)
  ) {
    return `Could not reach ${network}. Check your connection, then try again.`;
  }
  // The node answered with its own failure (InternalRpcError -32603, a nonce
  // or state error, LimitExceededRpcError, ...): reached, but refused.
  if (all.some((layer) => /RpcError$/.test(layer.name) || layer.code === -32603)) {
    return `${network} returned an error. Try again.`;
  }
  // `fetch` itself failed: the only plain fetch here is the credential issuer's.
  if (/failed to fetch|fetch failed|networkerror|load failed/i.test(said)) {
    return "Could not reach the credential issuer. Check your connection, then try again.";
  }
  if (unknown !== undefined) {
    const reason = reasonAfterLeadIn(unknown.message);
    return reason === null
      ? "The Oracle refused the proof and gave no reason."
      : `The Oracle refused the proof: ${sentence(reason)}`;
  }
  if (reverted !== undefined) return "The Oracle refused the proof and gave no reason.";
  for (const layer of all) {
    const line =
      firstStatement(layer.shortMessage) ??
      firstStatement(layer.message) ??
      firstStatement(layer.details);
    if (line !== null) return sentence(line);
  }
  return "Something went wrong. Try again.";
}
