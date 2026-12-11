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

const sentence = (line: string): string => (/[.!?]$/.test(line) ? line : `${line}.`);

/**
 * The panel's message for a failed proof or send. `network` names the chain
 * the gas is paid on (`Base Sepolia`).
 */
export function describeProofError(error: unknown, network: string): string {
  const all = layers(error);
  const said = all
    .flatMap((layer) => [layer.shortMessage, layer.details, layer.message, layer.reason])
    .join("\n");

  if (
    all.some((layer) => layer.name === "InsufficientFundsError") ||
    // Geth and anvil cap a gas estimate at what the balance buys: a zero cap is no ETH.
    /insufficient funds|exceeds allowance:? \(?0\b/i.test(said)
  ) {
    return `Not enough ETH on ${network} to pay the gas. Add some, then send again.`;
  }
  if (
    all.some(
      (layer) =>
        layer.name === "UserRejectedRequestError" || layer.code === 4001 || layer.code === "4001",
    ) ||
    /user (rejected|denied)/i.test(said)
  ) {
    return "You declined in your wallet. Nothing was sent.";
  }
  // A decoded Oracle error (`@xochi/sdk`'s ERC8262ContractError): its message is the reason.
  const decoded = all.find((layer) => layer.errorName !== "" && layer.message !== "");
  if (decoded !== undefined && decoded.name !== "ContractFunctionRevertedError") {
    return `The Oracle refused the proof: ${sentence(firstStatement(decoded.message) ?? decoded.errorName)}`;
  }
  const reverted = all.find((layer) => layer.name === "ContractFunctionRevertedError");
  if (reverted !== undefined) {
    const reason = reverted.reason || reverted.errorName || firstStatement(reverted.details);
    return reason
      ? `The Oracle refused the proof: ${sentence(reason)}`
      : "The Oracle refused the proof and gave no reason.";
  }
  for (const layer of all) {
    const line = firstStatement(layer.shortMessage) ?? firstStatement(layer.message);
    if (line !== null) return sentence(line);
  }
  return "Something went wrong. Try again.";
}
