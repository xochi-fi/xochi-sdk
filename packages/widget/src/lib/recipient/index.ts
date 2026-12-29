import { validateAddressForVm } from "@xochi/client";
import {
  BaseError,
  ccipRequest,
  ContractFunctionRevertedError,
  createPublicClient,
  custom,
  encodeFunctionData,
  getAddress,
  namehash,
  parseAbi,
  toCoinType,
  type Address,
  type CcipRequestParameters,
  type Hex,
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
  /**
   * The address came from a CCIP-read gateway (ERC-3668), which may mint a new
   * one per lookup. Stealth comes only from that address's own ERC-6538 entry;
   * the address is not remembered; use it only for the send it was resolved for.
   */
  readonly gatewayAddress?: true;
  /**
   * The recipient has a Stealth registration that could not be read as a meta-address.
   * They have Stealth, so a payer must not fall back to their public address.
   */
  readonly stealthUnreadable?: true;
}

export type ResolveResult =
  | {
      readonly status: "resolved";
      readonly recipient: ResolvedRecipient;
      /** ENS only: the name sets a different address for the payment chain. */
      readonly networkMismatch?: true;
    }
  | {
      readonly status: "not_found" | "expired" | "invalid" | "unavailable";
      readonly reason: string;
    };

export interface RecipientDeps {
  readonly mainnetClient: PublicClient;
  readonly clientFor: (chainId: number) => PublicClient | undefined;
  /** CCIP-read gateway request; defaults to viem's fetch. A seam for tests and recordings. */
  readonly ccipRequest?: (parameters: CcipRequestParameters) => Promise<Hex>;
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

/** @internal GNS (.gwei) and WNS (.wei) NameNFT registries on Ethereum. */
export const nameRegistries = {
  gns: "0x9D51D507BC7264d4fE8Ad1cf7Fe191933A0a81d6",
  wns: "0x0000000000696760E15f265e828DB644A0c242EB",
} as const;
// Token id is the ENS namehash of the full name (NameNFT computeId is pure).
// resolve() is zero once a name expires (no grace for resolution) or its
// parent does; ownerOf() still answers for such a token and reverts only for
// one never minted, which tells expired from missing.
const nameRegistryAbi = parseAbi([
  "function resolve(uint256 tokenId) view returns (address)",
  "function ownerOf(uint256 tokenId) view returns (address)",
  "function reverseResolve(address owner) view returns (string)",
]);

/** @internal */
export const ENS_RESOLVER = mainnet.contracts.ensUniversalResolver.address;
const ZK_MONEY_SUFFIX = ".zk.money";
// Same Universal Resolver and missing-user selector as the Shielded quote worker.
const ZK_MONEY_RESOLVER = "0x64969fb44091A7E5fA1213D30D7A7e8488edf693";
const USER_NOT_FOUND = "0x9a66e130";

/**
 * The tag in a zk.money link of the one form the design names
 * ("zk.money/@tag", with or without https:// and a subdomain), else null. A
 * scanned zk.money QR carries such a link; it reads as "@tag".
 */
export function zkMoneyLinkTag(input: string): string | null {
  const match = /^(?:https?:\/\/)?(?:[a-z0-9-]+\.)?zk\.money\/@([^/?#\s]+)\/?$/i.exec(input.trim());
  return match?.[1] ? `@${match[1]}` : null;
}

/**
 * How a dotless word with no prefix reads. The selected destination decides:
 * zk.money takes it as a tag, an ENS-named destination (such as a Privacy
 * Pools deposit) as `<word>.eth`. With none, as on Public and Stealth, it is
 * not a recipient.
 */
export type BareWord = "zkmoney" | "ens";

// An address pasted without its 0x (40+ hex characters) is never a bare word:
// read as a tag or a name it would pay whoever registered that string.
const BARE_HEX = /^[0-9a-f]{40,}$/;
const BARE_LABEL = /^[^\s.@/]+$/u;

// .wei and .gwei live outside the ENS registry; every other dotted name is
// ENS, including DNS-imported names such as *.fkey.id. A dotless word with no
// prefix is what `bareWord` says it is, else nothing.
export function classifyRecipientInput(
  input: string,
  bareWord?: BareWord,
): RecipientKind | "unknown" {
  const value = (zkMoneyLinkTag(input) ?? input).trim().toLowerCase();
  if (value.startsWith("st:")) return "stealth_meta";
  if (value.startsWith("0x") && !value.includes(".")) return "address";
  if (value.startsWith("@") || value.endsWith(ZK_MONEY_SUFFIX)) return "zkmoney";
  if (value.endsWith(".gwei")) return "gns";
  if (value.endsWith(".wei")) return "wns";
  if (/^[^\s.]+(?:\.[^\s.]+)+$/u.test(value)) return "ens";
  if (BARE_HEX.test(value)) return "unknown";
  if (bareWord === "zkmoney" && zkMoneyTagValid(value)) return "zkmoney";
  if (bareWord === "ens" && BARE_LABEL.test(value)) return "ens";
  return "unknown";
}

// Viem ENS and contract actions don't accept a signal. Return promptly on
// abort and prevent later lookups even if an in-flight RPC finishes afterward.
/**
 * @internal A lookup failure, fit for the console: viem's short message
 * without its call arguments, which carry names and addresses (privacy.test).
 */
export function lookupFailure(error: unknown): string {
  if (error instanceof BaseError) return error.shortMessage;
  if (error instanceof SafeLookupError) return error.message;
  return error instanceof Error ? error.name : typeof error;
}

/** @internal A failure whose message names no name, record, URL or address. */
export class SafeLookupError extends Error {
  override readonly name = "SafeLookupError";
}

/** @internal */
export async function abortable<T>(run: () => Promise<T>, signal?: AbortSignal): Promise<T> {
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

/** @internal Links the caller's signal to a deadline. The caller must call clear(). */
export function deadline(signal: AbortSignal | undefined, ms: number) {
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

function revertOf(error: unknown): ContractFunctionRevertedError | undefined {
  const revert =
    error instanceof BaseError &&
    error.walk((cause) => cause instanceof ContractFunctionRevertedError);
  return revert instanceof ContractFunctionRevertedError ? revert : undefined;
}

/** @internal An ENS read; a name or record that does not exist is null. */
export async function ensRecord<T>(
  read: () => Promise<T>,
  signal?: AbortSignal,
  zkMoney = false,
): Promise<T | null> {
  try {
    return await abortable(read, signal);
  } catch (error) {
    signal?.throwIfAborted();
    const revert = revertOf(error);
    if (revert) {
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

export interface PrimaryName {
  readonly name: string;
  readonly service: "ENS" | "GNS" | "WNS";
}

/**
 * Resolve the connected account's verified primary name. Forward verification
 * is mandatory for every service, so an old reverse record never labels the
 * wrong wallet. The on-chain "changed recently" log check is deliberately a
 * later phase; this function reads only current records.
 */
export async function resolvePrimaryName(
  address: Address,
  deps: RecipientDeps,
  signal?: AbortSignal,
): Promise<PrimaryName | undefined> {
  const ens = await reverseName(address, deps.mainnetClient, signal).catch((error: unknown) => {
    signal?.throwIfAborted();
    console.warn("ENS primary name lookup failed; trying GNS and WNS.", lookupFailure(error));
    return undefined;
  });
  if (ens) return { name: ens, service: "ENS" };

  for (const kind of ["gns", "wns"] as const) {
    signal?.throwIfAborted();
    const name = await abortable(
      () =>
        deps.mainnetClient.readContract({
          address: nameRegistries[kind],
          abi: nameRegistryAbi,
          functionName: "reverseResolve",
          args: [address],
        }),
      signal,
    ).catch((error: unknown) => {
      signal?.throwIfAborted();
      console.warn(`${kind.toUpperCase()} primary name lookup failed.`, lookupFailure(error));
      return "";
    });
    if (!name || classifyRecipientInput(name) !== kind) continue;
    const forward = await resolveRegistryName(kind, name, deps.mainnetClient, signal).catch(
      (error: unknown) => {
        signal?.throwIfAborted();
        console.warn(
          `${kind.toUpperCase()} primary name verification failed.`,
          lookupFailure(error),
        );
        return undefined;
      },
    );
    if (forward?.status === "resolved" && forward.address === address) {
      return { name, service: kind === "gns" ? "GNS" : "WNS" };
    }
  }
  return undefined;
}

interface RegistryEntry {
  chainId: number;
  metaAddress: string;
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
): Promise<RegistryEntry | undefined>;
async function registryEntry(
  address: Address,
  deps: RecipientDeps,
  signal: AbortSignal | undefined,
  strict: true,
): Promise<RegistryEntry | "unreadable" | undefined>;
/**
 * With `strict`, the first chain holding any registration decides: one that does not parse
 * is `"unreadable"`, never skipped for a lower chain or read as no registration.
 */
async function registryEntry(
  address: Address,
  deps: RecipientDeps,
  signal?: AbortSignal,
  strict = false,
): Promise<RegistryEntry | "unreadable" | undefined> {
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
      if (strict && typeof result.bytes === "string" && result.bytes.length > 2)
        return "unreadable";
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
  | { status: "published"; entry: RegistryEntry }
  | { status: "not_published" }
  | { status: "unknown" };

/** Read the first valid entry in configured lookup order, if that order can be verified. */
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

/** Whether publishing here takes precedence over the currently effective entry. */
export function canReplaceStealthRegistration(chainId: number, entryChainId: number): boolean {
  const priority = REGISTRY_CHAINS.indexOf(chainId);
  return priority >= 0 && priority <= REGISTRY_CHAINS.indexOf(entryChainId);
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

type NameAnswer =
  | { readonly status: "resolved"; readonly address: Address; readonly gateway: boolean }
  | { readonly status: "not_found" | "expired" };

async function resolveRegistryName(
  kind: "gns" | "wns",
  name: string,
  client: PublicClient,
  signal?: AbortSignal,
): Promise<NameAnswer> {
  const read = (functionName: "resolve" | "ownerOf") =>
    abortable(
      () =>
        client.readContract({
          address: nameRegistries[kind],
          abi: nameRegistryAbi,
          functionName,
          args: [BigInt(namehash(name))],
        }),
      signal,
    );
  const address = validAddress(await read("resolve"));
  if (address) return { status: "resolved", address, gateway: false };
  try {
    await read("ownerOf");
  } catch (error) {
    signal?.throwIfAborted();
    // Only a decoded revert proves the token was never minted.
    if (revertOf(error)) return { status: "not_found" };
    throw error;
  }
  return { status: "expired" };
}

// A client over the caller's transport that notes whether answering contacted a
// CCIP-read gateway. Built per lookup so the flag belongs to one name.
function gatewayTracking(deps: RecipientDeps) {
  let used = false;
  const fetchGateway = deps.ccipRequest ?? ccipRequest;
  const client = createPublicClient({
    chain: mainnet,
    transport: custom({ request: deps.mainnetClient.request }, { retryCount: 0 }),
    ccipRead: {
      request: (parameters) => {
        used = true;
        return fetchGateway(parameters);
      },
    },
  });
  return { client, gatewayUsed: () => used };
}

/**
 * Resolves an ENS name for the payment chain. A gateway may mint a new address
 * per query, so a gateway address is used as given and never compared with a
 * second answer; the default address is asked for only when the gateway has
 * none for the payment chain. On-chain answers keep the rule that the default
 * (coin type 60) address is the recipient and a different payment-chain
 * address blocks a Public send.
 */
async function resolveEnsName(
  name: string,
  deps: RecipientDeps,
  chainId: number | undefined,
  signal?: AbortSignal,
): Promise<NameAnswer & { readonly networkMismatch?: true }> {
  const { client, gatewayUsed } = gatewayTracking(deps);
  const read = async (coinType?: bigint) =>
    validAddress(
      await ensRecord(
        () =>
          client.getEnsAddress({
            name,
            ...(coinType !== undefined && { coinType }),
            universalResolverAddress: ENS_RESOLVER,
            strict: true,
          }),
        signal,
      ),
    );
  const answer = (address: Address | undefined, networkMismatch = false) =>
    address
      ? {
          status: "resolved" as const,
          address,
          gateway: gatewayUsed(),
          ...(networkMismatch && { networkMismatch: true as const }),
        }
      : { status: "not_found" as const };

  if (chainId === undefined || chainId === 1) return answer(await read());
  const onChain = await read(toCoinType(chainId));
  if (onChain && gatewayUsed()) return answer(onChain);
  const fallback = await read();
  if (gatewayUsed()) return answer(onChain ?? fallback);
  return answer(fallback, !!onChain && onChain !== fallback);
}

const NOT_FOUND = { status: "not_found", reason: "Recipient not found." } as const;
const EXPIRED = { status: "expired", reason: "Expired" } as const;

/**
 * Resolve once per send: a gateway-backed name can answer differently on every
 * call, so the caller sends to the address returned here and never re-resolves
 * between review and dispatch. `chainId` is the payment chain (default Ethereum).
 */
export async function resolveRecipient(
  input: string,
  deps: RecipientDeps,
  signal?: AbortSignal,
  chainId?: number,
  bareWord?: BareWord,
): Promise<ResolveResult> {
  // A zk.money link reads as the tag it names; a bare word on an ENS-named
  // destination reads as `<word>.eth`.
  const typed = zkMoneyLinkTag(input) ?? input.trim();
  const bareEns = bareWord === "ens" && classifyRecipientInput(typed) === "unknown";
  const value = bareEns && classifyRecipientInput(typed, "ens") === "ens" ? `${typed}.eth` : typed;
  const kind = classifyRecipientInput(value, bareWord);
  try {
    signal?.throwIfAborted();
    if (kind === "unknown") {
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
      if (!zkMoneyTagValid(alias)) return { status: "invalid", reason: "Invalid zk.money tag." };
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

    let address: Address;
    let name: string | undefined;
    let normalizedInput: string;
    let networkMismatch = false;
    let gateway = false;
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
      normalizedInput = name;
      const resolved =
        kind === "ens"
          ? await resolveEnsName(name, deps, chainId, signal)
          : await resolveRegistryName(kind, name, client, signal);
      signal?.throwIfAborted();
      if (resolved.status !== "resolved")
        return resolved.status === "expired" ? EXPIRED : NOT_FOUND;
      // A gateway address is unverifiable and may be single-use; it gets
      // Stealth only through its own registry entry, read below like any other.
      gateway = resolved.gateway;
      address = resolved.address;
      networkMismatch = "networkMismatch" in resolved;
    }

    // Display only: a failed or late reverse lookup leaves the address unnamed.
    const reverse = async () => {
      const bound = deadline(signal, LOOKUP_DEADLINE_MS);
      try {
        return await reverseName(address, client, bound.signal);
      } catch (error) {
        signal?.throwIfAborted();
        console.warn("Recipient primary name lookup failed.", lookupFailure(error));
      } finally {
        bound.clear();
      }
    };
    const [entry, reversed] = await Promise.all([
      registryEntry(address, deps, signal, true),
      kind === "address" ? reverse() : undefined,
    ]);
    if (reversed) name = reversed;
    const unreadable = entry === "unreadable";
    const stealthMetaAddress = entry && entry !== "unreadable" ? entry.metaAddress : undefined;
    signal?.throwIfAborted();
    return {
      status: "resolved",
      recipient: {
        kind,
        input: normalizedInput,
        address,
        ...(name && { name }),
        ...(stealthMetaAddress && { stealthMetaAddress }),
        ...(gateway && { gatewayAddress: true as const }),
        ...(unreadable && { stealthUnreadable: true as const }),
      },
      ...(networkMismatch && { networkMismatch: true }),
    };
  } catch (error) {
    if (!signal?.aborted) console.warn("Recipient lookup failed.", lookupFailure(error));
    return {
      status: "unavailable",
      reason: signal?.aborted ? "Recipient lookup cancelled." : "Recipient lookup unavailable.",
    };
  }
}
