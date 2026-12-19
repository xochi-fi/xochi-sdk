/**
 * Avatar for a verified name (ENS, GNS or WNS), per ENSIP-12.
 *
 * The record is the name's `avatar` text: an https URL, an ipfs://, ipns:// or
 * ar:// URI (served through a public gateway), an inline data:image URI, or an
 * NFT (CAIP-22/29 `eip155:<chain>/erc721:<contract>/<id>`, or erc1155). An NFT
 * counts only while the name's address owns it (ERC-721 `ownerOf`, or a
 * nonzero ERC-1155 `balanceOf`); the image then comes from the token metadata.
 *
 * The answer is an ordered list of image URLs to try. For an ENS name whose
 * record passed the checks above, ENS Labs' metadata service
 * (metadata.ens.domains, which renders the same record server-side) follows
 * the direct image: the record's own host or the IPFS gateway can be down, and
 * ipfs.io and dweb.link stopped serving content in 2026. GNS and WNS have no
 * such service, so their list is the direct image alone.
 *
 * Display only. Every failure (no record, an unreadable or unowned NFT, bad
 * metadata, a deadline) ends as an empty list, and the caller draws the
 * generated identicon instead; errors other than a missing record are logged
 * by service and cause only. The name, record, URLs and addresses stay out of
 * the console: the chip shows recipients (privacy.test).
 * A plain http: URL is refused rather than loaded as mixed content.
 */
import { getAddress, isAddress, namehash, parseAbi, type Address, type PublicClient } from "viem";
import {
  abortable,
  deadline,
  ENS_RESOLVER,
  ensRecord,
  lookupFailure,
  nameRegistries,
  type PrimaryName,
  type RecipientDeps,
} from "./index.js";

export const AVATAR_DEADLINE_MS = 8_000;
// ipfs.io and dweb.link answer 429 for content since their 2026 sunset.
const IPFS_GATEWAY = "https://ipfs.filebase.io";
const ENS_METADATA_AVATAR = "https://metadata.ens.domains/mainnet/avatar/";
const ARWEAVE_GATEWAY = "https://arweave.net";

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
  if (value.startsWith("<svg")) return `data:image/svg+xml,${encodeURIComponent(value)}`;
  return gatewayUrl(value);
}

// The fetchable https URL for a metadata or image URI, else null.
function gatewayUrl(uri: string): string | null {
  const ipfs = /^(ipfs|ipns):\/\/(?:ipfs\/|ipns\/)?(.+)$/i.exec(uri);
  if (ipfs) return `${IPFS_GATEWAY}/${ipfs[1]!.toLowerCase()}/${ipfs[2]}`;
  const arweave = /^ar:\/\/(.+)$/i.exec(uri);
  if (arweave) return `${ARWEAVE_GATEWAY}/${arweave[1]}`;
  if (!URL.canParse(uri)) return null;
  return new URL(uri).protocol === "https:" ? uri : null;
}

const defaultFetchJson: FetchJson = async (url, signal) => {
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error(`Token metadata answered ${response.status}.`);
  return response.json();
};

function metadataImage(metadata: unknown): string | null {
  if (typeof metadata !== "object" || metadata === null) return null;
  const record = metadata as Record<string, unknown>;
  const image = [record.image, record.image_url, record.image_data].find(
    (value): value is string => typeof value === "string" && value.length > 0,
  );
  return image ? imageUrl(image) : null;
}

const JSON_DATA = /^data:application\/json(;base64)?,/i;

async function tokenMetadata(
  uri: string,
  fetchJson: FetchJson,
  signal: AbortSignal,
): Promise<unknown> {
  const inline = JSON_DATA.exec(uri);
  if (inline) {
    const body = uri.slice(inline[0].length);
    return JSON.parse(inline[1] ? atob(body) : decodeURIComponent(body));
  }
  const url = gatewayUrl(uri);
  if (!url) throw new Error("Unsupported token metadata URI.");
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
  // ERC-1155 substitutes the id as 64 lowercase hex digits.
  const uri = erc721
    ? rawUri
    : rawUri.replace(/(?:0x)?\{id\}/, nft.tokenId.toString(16).padStart(64, "0"));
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
 * The avatar sources for `name`, whose verified address is `owner`: empty when
 * there is no usable avatar. Never throws; aborting returns an empty list.
 */
export async function resolveNameAvatar(
  name: PrimaryName,
  owner: Address,
  deps: AvatarDeps,
  signal?: AbortSignal,
): Promise<AvatarSources> {
  const bound = deadline(signal, AVATAR_DEADLINE_MS);
  try {
    const verdict = classifyRecord(
      name.service,
      await avatarRecord(name, deps.mainnetClient, bound.signal),
    );
    if (verdict.kind === "none") return [];
    const ensService =
      name.service === "ENS" ? [`${ENS_METADATA_AVATAR}${encodeURIComponent(name.name)}`] : [];
    if (verdict.kind === "image") return [verdict.url!, ...ensService];
    const owned = await ownsNft(verdict.nft, getAddress(owner), deps, bound.signal);
    if (!owned) return [];
    // Ownership is settled; a metadata or gateway failure still leaves ENS's service.
    const image = await nftImage(verdict.nft, deps, bound.signal).catch((error: unknown) => {
      if (signal?.aborted) throw error;
      console.warn(`${name.service} NFT avatar metadata is unavailable.`, lookupFailure(error));
      return undefined;
    });
    return [...(image ? [image] : []), ...ensService];
  } catch (error) {
    if (!signal?.aborted)
      console.warn(`${name.service} avatar lookup failed.`, lookupFailure(error));
    return [];
  } finally {
    bound.clear();
  }
}
