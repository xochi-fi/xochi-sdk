/**
 * Avatar for a verified name (ENS, GNS or WNS), per ENSIP-12.
 *
 * The record is the name's `avatar` text: an https URL, an ipfs://, ipns:// or
 * ar:// URI (served through a fixed gateway), an inline data:image URI, or an
 * NFT (CAIP-22/29 `eip155:<chain>/erc721:<contract>/<id>`, or erc1155). An NFT
 * counts only while the name's address owns it (ERC-721 `ownerOf`, or a
 * nonzero ERC-1155 `balanceOf`); the image then comes from the token metadata.
 *
 * Who loads what depends on whose name it is (`AvatarAudience`):
 *   - "self", the connected account: the direct image first (the record's own
 *     host, the token's metadata host, or the gateway), then, for ENS, ENS
 *     Labs' metadata service (metadata.ens.domains renders the same record
 *     server-side), since record hosts and gateways go down.
 *   - "counterparty", someone else's name (a recipient): no host the name's
 *     owner chooses is ever contacted, since a payee could log every sender's
 *     IP and timing there. The record and NFT ownership are read over the
 *     widget's own RPC, and the image comes only from ENS's metadata service.
 *     GNS and WNS have no such service, so a counterparty there gets none.
 *
 * Only public https hosts load: http:, IP literals, localhost, single-label
 * names and local suffixes (.local, .lan, .internal, .home.arpa) are refused,
 * so a record cannot make the widget probe the user's network. Metadata is
 * fetched without credentials or referrer and capped at
 * METADATA_MAX_BYTES.
 *
 * Display only. A definite miss (no record, an unusable record, an unowned
 * NFT, metadata without an image) is an empty list; a lookup that could not
 * finish (RPC error, deadline) throws AvatarLookupUnavailable, so a cache does
 * not keep the miss. Either way the caller draws the jazzicon. Logs carry the
 * service and cause only: the name, record, URLs and addresses stay out of the
 * console (privacy.test).
 */
import { getAddress, isAddress, namehash, parseAbi, type Address, type PublicClient } from "viem";
import {
  abortable,
  deadline,
  ENS_RESOLVER,
  ensRecord,
  lookupFailure,
  nameRegistries,
  SafeLookupError,
  type PrimaryName,
  type RecipientDeps,
} from "./index.js";

export const AVATAR_DEADLINE_MS = 8_000;
/** Token metadata larger than this is refused, inline or fetched. */
export const METADATA_MAX_BYTES = 256 * 1024;
/**
 * Fixed image hosts. Owner decision pending: ipfs.io and dweb.link answer 429
 * for content since their 2026 sunset, so IPFS goes through Filebase; ENS's
 * metadata service is the ENS fallback. Change them here.
 */
export const AVATAR_HOSTS = {
  ipfsGateway: "https://ipfs.filebase.io",
  arweaveGateway: "https://arweave.net",
  ensMetadataAvatar: "https://metadata.ens.domains/mainnet/avatar/",
} as const;

/** Whose name it is: the connected account's, or someone else's. */
export type AvatarAudience = "self" | "counterparty";

/** The lookup could not finish (RPC error or deadline); try again later. */
export class AvatarLookupUnavailable extends Error {
  override readonly name = "AvatarLookupUnavailable";
}

/** Token metadata JSON by URL; defaults to fetch. A seam for recorded responses. */
export type FetchJson = (url: string, signal: AbortSignal) => Promise<unknown>;

export interface AvatarDeps extends RecipientDeps {
  readonly fetchJson?: FetchJson;
}

const textAbi = parseAbi(["function text(uint256 tokenId, string key) view returns (string)"]);
const nftAbi = parseAbi([
  "function ownerOf(uint256 tokenId) view returns (address)",
  "function tokenURI(uint256 tokenId) view returns (string)",
  "function balanceOf(address account, uint256 id) view returns (uint256)",
  "function uri(uint256 id) view returns (string)",
]);

export interface NftReference {
  readonly chainId: number;
  readonly standard: "erc721" | "erc1155";
  readonly contract: Address;
  readonly tokenId: bigint;
}

/** CAIP-22/29 NFT reference (also the legacy `did:nft:` form), else null. */
export function parseNftReference(record: string): NftReference | null {
  const value = record
    .trim()
    .replace(/^did:nft:/i, "")
    .replace(/_/g, "/");
  const match = /^eip155:(\d+)\/(erc721|erc1155):(0x[0-9a-f]{40})\/(\d+|0x[0-9a-f]+)$/i.exec(value);
  if (!match) return null;
  const [, chainId, standard, contract, tokenId] = match;
  if (!isAddress(contract!, { strict: false })) return null;
  return {
    chainId: Number(chainId),
    standard: standard!.toLowerCase() as NftReference["standard"],
    contract: getAddress(contract!),
    tokenId: BigInt(tokenId!),
  };
}

/**
 * A displayable URL for an image URI: https and data:image as given, raw SVG
 * markup as a data URI, IPFS/IPNS/Arweave through a gateway. Anything else
 * (http:, javascript:, a bare string) is null.
 */
export function imageUrl(uri: string): string | null {
  const value = uri.trim();
  if (/^data:image\//i.test(value)) return value;
  // Raw SVG markup (`image_data`), with or without an XML declaration.
  if (/^(<\?xml[^>]*>\s*)?<svg[\s>]/i.test(value)) {
    return `data:image/svg+xml,${encodeURIComponent(value)}`;
  }
  return gatewayUrl(value);
}

const LOCAL_SUFFIXES = [".localhost", ".local", ".lan", ".internal", ".home.arpa", ".test"];

/**
 * Whether a host is a public DNS name: not an IP literal (v4, v6 or a numeric
 * shorthand), not localhost, not a single label and not a local-use suffix.
 */
export function isPublicHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  if (host.startsWith("[")) return false;
  if (!host.includes(".")) return false;
  // The URL parser normalises IPv4 forms (0x7f.1, 2130706433) to dotted decimal.
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) return false;
  return !LOCAL_SUFFIXES.some((suffix) => host === suffix.slice(1) || host.endsWith(suffix));
}

// The fetchable https URL for a metadata or image URI, else null.
function gatewayUrl(uri: string): string | null {
  const ipfs = /^(ipfs|ipns):\/\/(?:ipfs\/|ipns\/)?(.+)$/i.exec(uri);
  if (ipfs) return `${AVATAR_HOSTS.ipfsGateway}/${ipfs[1]!.toLowerCase()}/${ipfs[2]}`;
  const arweave = /^ar:\/\/(.+)$/i.exec(uri);
  if (arweave) return `${AVATAR_HOSTS.arweaveGateway}/${arweave[1]}`;
  if (!URL.canParse(uri)) return null;
  const url = new URL(uri);
  if (url.protocol !== "https:" || url.username || url.password) return null;
  return isPublicHost(url.hostname) ? url.href : null;
}

async function readCapped(response: Response): Promise<string> {
  const declared = Number(response.headers.get("content-length"));
  if (declared > METADATA_MAX_BYTES) throw new SafeLookupError("Token metadata is too large.");
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > METADATA_MAX_BYTES) {
      await reader.cancel();
      throw new SafeLookupError("Token metadata is too large.");
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

const defaultFetchJson: FetchJson = async (url, signal) => {
  const response = await fetch(url, {
    signal,
    credentials: "omit",
    referrerPolicy: "no-referrer",
    redirect: "error",
  });
  if (!response.ok) throw new SafeLookupError(`Token metadata answered ${response.status}.`);
  return JSON.parse(await readCapped(response));
};

function metadataImage(metadata: unknown): string | null {
  if (typeof metadata !== "object" || metadata === null) return null;
  const record = metadata as Record<string, unknown>;
  const image = [record.image, record.image_url, record.image_data].find(
    (value): value is string => typeof value === "string" && value.length > 0,
  );
  return image ? imageUrl(image) : null;
}

// data:application/json with optional parameters (;utf8, ;charset=utf-8) and ;base64.
const JSON_DATA = /^data:application\/json((?:;[^;,]*)*?)(;base64)?,/i;

/** @internal Inline (data:) token metadata, else undefined. */
export function inlineMetadata(uri: string): unknown {
  const inline = JSON_DATA.exec(uri);
  if (!inline) return undefined;
  const body = uri.slice(inline[0].length);
  if (body.length > METADATA_MAX_BYTES * 2)
    throw new SafeLookupError("Token metadata is too large.");
  if (inline[2]) {
    const bytes = Uint8Array.from(atob(body), (char) => char.charCodeAt(0));
    return JSON.parse(new TextDecoder().decode(bytes));
  }
  // Percent-encoded per RFC 2397, though many contracts inline raw JSON.
  try {
    return JSON.parse(decodeURIComponent(body));
  } catch {
    return JSON.parse(body);
  }
}

async function tokenMetadata(
  uri: string,
  fetchJson: FetchJson,
  signal: AbortSignal,
): Promise<unknown> {
  if (JSON_DATA.test(uri)) return inlineMetadata(uri);
  const url = gatewayUrl(uri);
  if (!url) throw new SafeLookupError("Unsupported token metadata URI.");
  return fetchJson(url, signal);
}

function nftClient(nft: NftReference, deps: AvatarDeps): PublicClient | undefined {
  return nft.chainId === 1 ? deps.mainnetClient : deps.clientFor(nft.chainId);
}

// ENSIP-12: the NFT must belong to the address the name resolves to.
async function ownsNft(
  nft: NftReference,
  owner: Address,
  deps: AvatarDeps,
  signal: AbortSignal,
): Promise<boolean> {
  const client = nftClient(nft, deps);
  if (!client) {
    console.warn(`NFT avatar not shown: the widget does not read chain ${nft.chainId}.`);
    return false;
  }
  const owned =
    nft.standard === "erc721"
      ? (await abortable(
          () =>
            client.readContract({
              address: nft.contract,
              abi: nftAbi,
              functionName: "ownerOf",
              args: [nft.tokenId],
            }),
          signal,
        )) === owner
      : (await abortable(
          () =>
            client.readContract({
              address: nft.contract,
              abi: nftAbi,
              functionName: "balanceOf",
              args: [owner, nft.tokenId],
            }),
          signal,
        )) > 0n;
  if (!owned) console.warn("NFT avatar not shown: the name's address does not own the token.");
  return owned;
}

async function nftImage(
  nft: NftReference,
  deps: AvatarDeps,
  signal: AbortSignal,
): Promise<string | undefined> {
  const client = nftClient(nft, deps)!;
  const erc721 = nft.standard === "erc721";
  const rawUri = await abortable(
    () =>
      client.readContract({
        address: nft.contract,
        abi: nftAbi,
        functionName: erc721 ? "tokenURI" : "uri",
        args: [nft.tokenId],
      }),
    signal,
  );
  // ERC-1155 substitutes the id as 64 lowercase hex digits, wherever it appears.
  const uri = erc721
    ? rawUri
    : rawUri.replace(/(?:0x)?\{id\}/g, nft.tokenId.toString(16).padStart(64, "0"));
  const image = metadataImage(await tokenMetadata(uri, deps.fetchJson ?? defaultFetchJson, signal));
  if (!image) console.warn("NFT avatar not shown: its metadata has no usable image.");
  return image ?? undefined;
}

async function avatarRecord(
  { name, service }: PrimaryName,
  client: PublicClient,
  signal: AbortSignal,
): Promise<string | null> {
  if (service === "ENS") {
    return ensRecord(
      () =>
        client.getEnsText({
          name,
          key: "avatar",
          universalResolverAddress: ENS_RESOLVER,
          strict: true,
        }),
      signal,
    );
  }
  const registry = nameRegistries[service === "GNS" ? "gns" : "wns"];
  return abortable(
    () =>
      client.readContract({
        address: registry,
        abi: textAbi,
        functionName: "text",
        args: [BigInt(namehash(name)), "avatar"],
      }),
    signal,
  );
}

/** The image URLs to try, best first, for `name` whose verified address is `owner`. */
export type AvatarSources = readonly string[];

type Verdict =
  | { readonly kind: "none" }
  | { readonly kind: "image"; readonly url: string | null }
  | { readonly kind: "nft"; readonly nft: NftReference };

function classifyRecord(service: string, record: string | null | undefined): Verdict {
  const value = record?.trim();
  if (!value) return { kind: "none" };
  const nft = parseNftReference(value);
  if (nft) return { kind: "nft", nft };
  if (/^(eip155|did:nft):/i.test(value)) {
    console.warn(`${service} avatar record is not a valid NFT reference.`);
    return { kind: "none" };
  }
  const url = imageUrl(value);
  if (!url) console.warn(`${service} avatar record is not a supported image URI.`);
  return url ? { kind: "image", url } : { kind: "none" };
}

/**
 * The avatar sources for `name`, whose verified address is `owner`, as
 * `audience` may load them: empty when there is no usable avatar. Throws
 * AvatarLookupUnavailable when the lookup could not finish, and the caller's
 * abort reason when aborted.
 */
export async function resolveNameAvatar(
  name: PrimaryName,
  owner: Address,
  deps: AvatarDeps,
  audience: AvatarAudience,
  signal?: AbortSignal,
): Promise<AvatarSources> {
  const ensService =
    name.service === "ENS"
      ? [`${AVATAR_HOSTS.ensMetadataAvatar}${encodeURIComponent(name.name)}`]
      : [];
  // A counterparty's image comes only from ENS's service; without one, read nothing.
  if (audience === "counterparty" && ensService.length === 0) return [];
  const bound = deadline(signal, AVATAR_DEADLINE_MS);
  try {
    const verdict = classifyRecord(
      name.service,
      await avatarRecord(name, deps.mainnetClient, bound.signal),
    );
    if (verdict.kind === "none") return [];
    if (verdict.kind === "nft") {
      const owned = await ownsNft(verdict.nft, getAddress(owner), deps, bound.signal);
      if (!owned) return [];
    }
    if (audience === "counterparty") return ensService;
    if (verdict.kind === "image") return [verdict.url!, ...ensService];
    // Ownership is settled; a metadata or gateway failure still leaves ENS's service.
    const image = await nftImage(verdict.nft, deps, bound.signal).catch((error: unknown) => {
      signal?.throwIfAborted();
      console.warn(`${name.service} NFT avatar metadata is unavailable.`, lookupFailure(error));
      return undefined;
    });
    return [...(image ? [image] : []), ...ensService];
  } catch (error) {
    signal?.throwIfAborted();
    console.warn(`${name.service} avatar lookup failed.`, lookupFailure(error));
    throw new AvatarLookupUnavailable(`${name.service} avatar lookup failed.`, { cause: error });
  } finally {
    bound.clear();
  }
}
