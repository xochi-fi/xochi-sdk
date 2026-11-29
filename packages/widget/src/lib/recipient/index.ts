import { validateAddressForVm } from "@xochi/client";
import {
  BaseError,
  ContractFunctionRevertedError,
  encodeFunctionData,
  getAddress,
  namehash,
  parseAbi,
  type Address,
  type PublicClient,
} from "viem";
import { mainnet } from "viem/chains";
import { normalize } from "viem/ens";
import { parseStealthMetaAddress } from "../../pages/send/stealthRecipient.js";
import { normalizeZkMoneyTag, zkMoneyTagValid } from "../../pages/trade/zkMoney.js";

export type RecipientKind = "address" | "ens" | "gns" | "wns" | "zkmoney" | "stealth_meta";

export interface ResolvedRecipient {
  readonly kind: RecipientKind;
  readonly input: string;
  readonly name?: string;
  readonly address?: Address;
  readonly stealthMetaAddress?: string;
  readonly shieldedAlias?: string;
}

export type ResolveResult =
  | { readonly status: "resolved"; readonly recipient: ResolvedRecipient }
  | {
      readonly status: "not_found" | "invalid" | "unsupported" | "unavailable";
      readonly reason: string;
    };

export interface RecipientDeps {
  readonly mainnetClient: PublicClient;
  readonly clientFor: (chainId: number) => PublicClient | undefined;
}

const REGISTRY = "0x6538E6bf4B0eBd30A8Ea093027Ac2422ce5d6538";
// Canonical CREATE2 deployment, present on every chain listed, so reads skip
// eth_getCode. Ethereum takes priority, then Base, then the rest in order.
// First valid entry wins: a cleared Ethereum entry does not mask an older one
// elsewhere. Cleared and never-registered both read as empty bytes; telling
// them apart needs a mainnet archive log query the free RPCs refuse. Revisit
// once the widget has a log-capable endpoint.
const REGISTRY_CHAINS: readonly number[] = [
  1, 8453, 42161, 10, 100, 137, 534352, 11155111, 84532, 421614, 11155420,
];
// Bounds the whole registry read and the reverse name; a stalled chain ends as
// unavailable instead of holding the lookup through transport retries.
export const LOOKUP_DEADLINE_MS = 5_000;
const registryAbi = parseAbi([
  "function stealthMetaAddressOf(address registrant, uint256 schemeId) view returns (bytes)",
  "function registerKeys(uint256 schemeId, bytes stealthMetaAddress)",
]);
const SCHEME_ID = 1n;
const STEALTH_PREFIX = "st:eth:";

const nameRegistries = {
  gns: "0x9D51D507BC7264d4fE8Ad1cf7Fe191933A0a81d6",
  wns: "0x0000000000696760E15f265e828DB644A0c242EB",
} as const;
// Token id is the ENS namehash of the full name (NameNFT computeId is pure).
const nameRegistryAbi = parseAbi(["function resolve(uint256 tokenId) view returns (address)"]);

const ENS_RESOLVER = mainnet.contracts.ensUniversalResolver.address;
const ZK_MONEY_SUFFIX = ".zk.money";
// Same Universal Resolver and missing-user selector as the Shielded quote worker.
const ZK_MONEY_RESOLVER = "0x64969fb44091A7E5fA1213D30D7A7e8488edf693";
const USER_NOT_FOUND = "0x9a66e130";

export function classifyRecipientInput(input: string): RecipientKind | "unknown" {
  const value = input.trim().toLowerCase();
  if (value.startsWith("st:")) return "stealth_meta";
  if (value.startsWith("0x") && !value.includes(".")) return "address";
  if (value.startsWith("@") || value.endsWith(ZK_MONEY_SUFFIX)) return "zkmoney";
  if (value.endsWith(".eth")) return "ens";
  if (value.endsWith(".gwei")) return "gns";
  if (value.endsWith(".wei")) return "wns";
  return "unknown";
}

// Viem ENS and contract actions don't accept a signal. Return promptly on
// abort and prevent later lookups even if an in-flight RPC finishes afterward.
async function abortable<T>(run: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return run();
  signal.throwIfAborted();
  let onAbort!: () => void;
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    return await Promise.race([aborted, run()]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

// Links the caller's signal to a deadline. The caller must call clear().
function deadline(signal: AbortSignal | undefined, ms: number) {
  const controller = new AbortController();
  const abort = () => controller.abort(signal?.reason);
  const timer = setTimeout(() => controller.abort(new Error("Lookup deadline.")), ms);
  if (signal?.aborted) abort();
  signal?.addEventListener("abort", abort, { once: true });
  return {
    signal: controller.signal,
    clear: () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
    },
  };
}

function validAddress(value: string | null | undefined): Address | undefined {
  if (!value || !validateAddressForVm(value, "evm").valid) return undefined;
  return getAddress(value);
}

function validMetaAddress(value: string): string | undefined {
  const parsed = parseStealthMetaAddress(value);
  return parsed.ok ? parsed.recipient.encoded : undefined;
}

async function ensRecord<T>(
  read: () => Promise<T>,
  signal?: AbortSignal,
  zkMoney = false,
): Promise<T | null> {
  try {
    return await abortable(read, signal);
  } catch (error) {
    signal?.throwIfAborted();
    const revert =
      error instanceof BaseError &&
      error.walk((cause) => cause instanceof ContractFunctionRevertedError);
    if (revert instanceof ContractFunctionRevertedError) {
      const { errorName, args } = revert.data ?? {};
      if (
        errorName === "ResolverNotFound" ||
        errorName === "UnsupportedResolverProfile" ||
        errorName === "ReverseAddressMismatch" ||
        (zkMoney && errorName === "ResolverError" && args?.[0] === USER_NOT_FOUND)
      ) {
        return null;
      }
    }
    throw error;
  }
}

async function reverseName(
  address: Address,
  client: PublicClient,
  signal?: AbortSignal,
): Promise<string | undefined> {
  // Viem's universal resolver verifies that the primary name resolves back.
  const name = await ensRecord(
    () => client.getEnsName({ address, universalResolverAddress: ENS_RESOLVER, strict: true }),
    signal,
  );
  return name ? normalize(name) : undefined;
}

export interface RegistryEntry {
  readonly chainId: number;
  readonly metaAddress: string;
}

type RegistryRead = { readonly ok: true; readonly bytes: string } | { readonly ok: false };

// Reads every configured chain at once, then decides in priority order: the
// first chain with a valid entry wins, an empty or invalid entry passes to the
// next chain, and an error or timeout on a chain ahead of the winner makes the
// whole result unavailable. Fail closed: a lower chain's answer never stands in
// for a higher chain that could not be read, since that chain may hold the
// recipient's current keys. Errors behind the winner are irrelevant.
async function registryEntry(
  address: Address,
  deps: RecipientDeps,
  signal?: AbortSignal,
): Promise<RegistryEntry | undefined> {
  signal?.throwIfAborted();
  const bound = deadline(signal, LOOKUP_DEADLINE_MS);
  try {
    const reads = REGISTRY_CHAINS.flatMap((chainId) => {
      const client = chainId === 1 ? deps.mainnetClient : deps.clientFor(chainId);
      if (!client) return [];
      const read: Promise<RegistryRead> = abortable(
        () =>
          client.readContract({
            address: REGISTRY,
            abi: registryAbi,
            functionName: "stealthMetaAddressOf",
            args: [address, SCHEME_ID],
          }),
        bound.signal,
      ).then(
        (bytes) => ({ ok: true, bytes }),
        () => ({ ok: false }),
      );
      return [{ chainId, read }];
    });
    for (const { chainId, read } of reads) {
      const result = await read;
      signal?.throwIfAborted();
      // An RPC error cannot establish that a recipient lacks a private destination.
      if (!result.ok) throw new Error("Registry lookup unavailable.");
      const metaAddress = validMetaAddress(`${STEALTH_PREFIX}${result.bytes}`);
      if (metaAddress) return { chainId, metaAddress };
    }
    return undefined;
  } finally {
    bound.clear();
  }
}

/** Use readStealthRegistration when absence must be distinguished from a lookup failure. */
export async function lookupStealthMetaAddress(
  address: Address,
  deps: RecipientDeps,
  signal?: AbortSignal,
): Promise<string | undefined> {
  try {
    if (validAddress(address)) return (await registryEntry(address, deps, signal))?.metaAddress;
  } catch {
    return undefined;
  }
}

export type StealthRegistration =
  | { readonly status: "not_published" | "unknown" }
  | { readonly status: "published"; readonly entry: RegistryEntry };

/** Whether two meta-addresses carry the same keys (case-insensitive hex). */
export function sameMetaAddress(a: string, b: string): boolean {
  const left = validMetaAddress(a);
  return left !== undefined && left === validMetaAddress(b);
}

/**
 * Whether registering on `chainId` changes what senders resolve while `entry`
 * stands: the same chain, or one read before it. Unlisted chains never do.
 */
export function registryOutranks(chainId: number, entry: RegistryEntry): boolean {
  const rank = REGISTRY_CHAINS.indexOf(chainId);
  return rank !== -1 && rank <= REGISTRY_CHAINS.indexOf(entry.chainId);
}

/** The entry senders resolve for this address: the highest-priority valid one. */
export async function readStealthRegistration(
  address: Address,
  deps: RecipientDeps,
  signal?: AbortSignal,
): Promise<StealthRegistration> {
  try {
    if (!validAddress(address)) return { status: "unknown" };
    const entry = await registryEntry(address, deps, signal);
    return entry ? { status: "published", entry } : { status: "not_published" };
  } catch {
    return { status: "unknown" };
  }
}

/** Build unsigned calldata for a verified deployment. */
export function buildRegisterStealthMetaAddressTx(
  metaAddress: string,
  chainId: number,
): { to: Address; data: `0x${string}`; value: 0n } {
  if (!REGISTRY_CHAINS.includes(chainId)) throw new Error("Unsupported registry chain.");
  const parsed = parseStealthMetaAddress(metaAddress);
  if (!parsed.ok) throw new Error("Invalid stealth meta-address.");
  return {
    to: REGISTRY,
    data: encodeFunctionData({
      abi: registryAbi,
      functionName: "registerKeys",
      args: [
        SCHEME_ID,
        `0x${parsed.recipient.spendingPubKey.slice(2)}${parsed.recipient.viewingPubKey.slice(2)}`,
      ],
    }),
    value: 0n,
  };
}

function resolveRegistryName(
  kind: "gns" | "wns",
  name: string,
  client: PublicClient,
  signal?: AbortSignal,
): Promise<Address> {
  return abortable(
    () =>
      client.readContract({
        address: nameRegistries[kind],
        abi: nameRegistryAbi,
        functionName: "resolve",
        args: [BigInt(namehash(name))],
      }),
    signal,
  );
}

const NOT_FOUND = { status: "not_found", reason: "Recipient not found." } as const;

export async function resolveRecipient(
  input: string,
  deps: RecipientDeps,
  signal?: AbortSignal,
): Promise<ResolveResult> {
  const value = input.trim();
  const kind = classifyRecipientInput(value);
  try {
    signal?.throwIfAborted();
    if (kind === "unknown") {
      if (/^[^\s.]+(?:\.[^\s.]+)+$/u.test(value)) {
        return { status: "unsupported", reason: "Unsupported name suffix." };
      }
      return { status: "invalid", reason: "Enter a recipient name or address." };
    }
    if (kind === "stealth_meta") {
      const parsed = parseStealthMetaAddress(value);
      if (!parsed.ok) return { status: "invalid", reason: "Invalid stealth meta-address." };
      const encoded = parsed.recipient.encoded;
      return {
        status: "resolved",
        recipient: { kind, input: encoded, stealthMetaAddress: encoded },
      };
    }
    const client = deps.mainnetClient;
    if (kind === "zkmoney") {
      const bareAlias = normalizeZkMoneyTag(value);
      const alias = bareAlias.endsWith(ZK_MONEY_SUFFIX)
        ? bareAlias.slice(0, -ZK_MONEY_SUFFIX.length)
        : bareAlias;
      if (!zkMoneyTagValid(alias)) return { status: "invalid", reason: "Invalid zk.money alias." };
      const name = `${alias}${ZK_MONEY_SUFFIX}`;
      const deposit = await ensRecord(
        () =>
          client.getEnsAddress({
            name: normalize(name),
            universalResolverAddress: ZK_MONEY_RESOLVER,
            strict: true,
          }),
        signal,
        true,
      );
      if (!validAddress(deposit)) return NOT_FOUND;
      // The quote worker binds a fresh one-time address when settling the alias.
      return { status: "resolved", recipient: { kind, input: alias, name, shieldedAlias: alias } };
    }

    let address: Address | undefined;
    let name: string | undefined;
    let normalizedInput: string;
    if (kind === "address") {
      const validation = validateAddressForVm(value, "evm");
      if (!validation.valid) {
        return { status: "invalid", reason: validation.error ?? "Invalid Ethereum address" };
      }
      address = getAddress(value);
      normalizedInput = address;
    } else {
      try {
        name = normalize(value);
      } catch {
        return { status: "invalid", reason: "Invalid recipient name." };
      }
      const canonicalName = name;
      normalizedInput = name;
      const resolved =
        kind === "ens"
          ? await ensRecord(
              () =>
                client.getEnsAddress({
                  name: canonicalName,
                  universalResolverAddress: ENS_RESOLVER,
                  strict: true,
                }),
              signal,
            )
          : await resolveRegistryName(kind, canonicalName, client, signal);
      address = validAddress(resolved);
      if (!address) return NOT_FOUND;
    }

    // Display only: a failed or late reverse lookup leaves the address unnamed.
    const reverse = async () => {
      const bound = deadline(signal, LOOKUP_DEADLINE_MS);
      try {
        return await reverseName(address, client, bound.signal);
      } catch {
        signal?.throwIfAborted();
      } finally {
        bound.clear();
      }
    };
    const [entry, reversed] = await Promise.all([
      registryEntry(address, deps, signal),
      kind === "address" ? reverse() : undefined,
    ]);
    if (reversed) name = reversed;
    const stealthMetaAddress = entry?.metaAddress;
    signal?.throwIfAborted();
    return {
      status: "resolved",
      recipient: {
        kind,
        input: normalizedInput,
        address,
        ...(name && { name }),
        ...(stealthMetaAddress && { stealthMetaAddress }),
      },
    };
  } catch {
    return {
      status: "unavailable",
      reason: signal?.aborted ? "Recipient lookup cancelled." : "Recipient lookup unavailable.",
    };
  }
}
