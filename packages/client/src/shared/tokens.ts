import {
  BITCOIN_MAINNET_CHAIN_ID,
  CANTON_COIN_MAINNET,
  NATIVE_ETH_ASSET_ID,
  SOLANA_MAINNET_CHAIN_ID,
} from "@xochi/signer";
import type { ChainId } from "./chains.js";
import {
  CHAIN_NATIVE_CURRENCY,
  SUPPORTED_CHAIN_IDS,
  isCantonDestinationChainId,
  isChainId,
  isTronChainId,
} from "./chains.js";

/** Display name only. Keep the original symbol in requests and stored data. */
export function tokenLabel(symbol: string): string {
  return symbol === "USDC_E" ? "USDC.e" : symbol;
}

/** Address, symbol, name, and base-unit precision for a known token contract. */
export interface TokenInfo {
  readonly address: string;
  readonly symbol: string;
  readonly name: string;
  readonly decimals: number;
  /** Known only as a long-tail origin: a host with long-tail sales off must not list it. */
  readonly longTail?: true;
}

/** Tron mainnet USDT (TRC-20). Base58 addresses are case-sensitive. */
export const TRON_USDT: TokenInfo = {
  address: "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t",
  symbol: "USDT",
  name: "Tether USD",
  decimals: 6,
};

/** Tron mainnet USDC (TRC-20). Base58 addresses are case-sensitive. */
export const TRON_USDC: TokenInfo = {
  address: "TEkxiTehnzSmSe2XqrBj4w32RUN966rdz8",
  symbol: "USDC",
  name: "USD Coin",
  decimals: 6,
};

/** Known Tron tokens keyed by their verbatim base58 address. */
export const TRON_TOKENS_BY_ADDRESS: Readonly<Record<string, TokenInfo | undefined>> =
  Object.freeze(
    Object.assign(Object.create(null) as Record<string, TokenInfo | undefined>, {
      [TRON_USDT.address]: TRON_USDT,
      [TRON_USDC.address]: TRON_USDC,
    }),
  );

/**
 * Canton Coin on Canton MainNet. Its `address` is the instrument id (the DSO
 * party, SPEC.md §3.3), case-sensitive and compared verbatim. Ten decimals: a
 * Canton Coin amount is a Daml `Decimal` with ten fractional digits.
 */
export const CANTON_COIN: TokenInfo = {
  address: CANTON_COIN_MAINNET,
  symbol: "CC",
  name: "Canton Coin",
  decimals: 10,
};

/**
 * Token metadata by supported EVM chain.
 *
 * This registry answers only whether the client can resolve a token's metadata.
 * Presence here MUST NOT be interpreted as route availability. Query the live
 * capability `routes` contract with `advertisedRoute` before offering a route.
 */
export const TOKENS: Readonly<Record<ChainId, readonly TokenInfo[]>> = {
  1: [
    {
      address: "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2",
      symbol: "WETH",
      name: "Wrapped Ether",
      decimals: 18,
    },
    {
      address: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
      symbol: "USDC",
      name: "USD Coin",
      decimals: 6,
    },
    {
      address: "0xdAC17F958D2ee523a2206206994597C13D831ec7",
      symbol: "USDT",
      name: "Tether USD",
      decimals: 6,
    },
    {
      address: "0x6B175474E89094C44Da98b954EedeAC495271d0F",
      symbol: "DAI",
      name: "Dai Stablecoin",
      decimals: 18,
    },
    {
      address: "0x39b8B6385416f4cA36a20319F70D28621895279D",
      symbol: "EURe",
      name: "Monerium EURe",
      decimals: 18,
    },
    {
      address: "0xB58E61C3098d85632Df34EecfB899A1Ed80921cB",
      symbol: "ZCHF",
      name: "Frankencoin",
      decimals: 18,
    },
    {
      address: "0x6c3ea9036406852006290770BEdFcAbA0e23A0e8",
      symbol: "PYUSD",
      name: "PayPal USD",
      decimals: 6,
    },
    {
      address: "0x1aBaEA1f7C830bD89Acc67eC4af516284b1bC33c",
      symbol: "EURC",
      name: "Euro Coin",
      decimals: 6,
    },
  ],
  10: [
    {
      address: "0x4200000000000000000000000000000000000006",
      symbol: "WETH",
      name: "Wrapped Ether",
      decimals: 18,
    },
    {
      address: "0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85",
      symbol: "USDC",
      name: "USD Coin",
      decimals: 6,
    },
    {
      address: "0x94b008aA00579c1307B0EF2c499aD98a8ce58e58",
      symbol: "USDT",
      name: "Tether USD",
      decimals: 6,
    },
    {
      address: "0xDA10009cBd5D07dd0CeCc66161FC93D7c9000da1",
      symbol: "DAI",
      name: "MakerDAO Optimism Bridged DAI",
      decimals: 18,
    },
  ],
  137: [
    {
      address: "0x7ceB23fD6bC0adD59E62ac25578270cFf1b9f619",
      symbol: "WETH",
      name: "Wrapped Ether",
      decimals: 18,
    },
    {
      address: "0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359",
      symbol: "USDC",
      name: "USD Coin",
      decimals: 6,
    },
    {
      address: "0xc2132D05D31c914a87C6611C10748AEb04B58e8F",
      symbol: "USDT",
      name: "Tether USD",
      decimals: 6,
    },
  ],
  42161: [
    {
      address: "0x82aF49447D8a07e3bd95BD0d56f35241523fBab1",
      symbol: "WETH",
      name: "Wrapped Ether",
      decimals: 18,
    },
    {
      address: "0xaf88d065e77c8cC2239327C5EDb3A432268e5831",
      symbol: "USDC",
      name: "USD Coin",
      decimals: 6,
    },
    {
      address: "0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9",
      symbol: "USDT",
      name: "Tether USD",
      decimals: 6,
    },
    {
      address: "0xDA10009cBd5D07dd0CeCc66161FC93D7c9000da1",
      symbol: "DAI",
      name: "MakerDAO Arbitrum Bridged DAI",
      decimals: 18,
    },
    {
      address: "0x0c06cCF38114ddfc35e07427B9424adcca9F44F8",
      symbol: "EURe",
      name: "Monerium EURe",
      decimals: 18,
    },
    {
      address: "0x46850aD61C2B7d64d08c9C754F45254596696984",
      symbol: "PYUSD",
      name: "PayPal USD",
      decimals: 6,
    },
    {
      address: "0x539bdE0d7Dbd336b79148AA742883198BBF60342",
      symbol: "MAGIC",
      name: "MAGIC",
      decimals: 18,
      longTail: true,
    },
  ],
  8453: [
    {
      address: "0x4200000000000000000000000000000000000006",
      symbol: "WETH",
      name: "Wrapped Ether",
      decimals: 18,
    },
    {
      address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
      symbol: "USDC",
      name: "USD Coin",
      decimals: 6,
    },
    {
      address: "0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2",
      symbol: "USDT",
      name: "Tether USD",
      decimals: 6,
    },
    {
      address: "0x50c5725949A6F0c72E6C4a641F24049A917DB0Cb",
      symbol: "DAI",
      name: "L2 Standard Bridged DAI",
      decimals: 18,
    },
    {
      address: "0xD4dD9e2F021BB459D5A5f6c24C12fE09c5D45553",
      symbol: "ZCHF",
      name: "Frankencoin",
      decimals: 18,
    },
    {
      address: "0x60a3E35Cc302bFA44Cb288Bc5a4F316Fdb1adb42",
      symbol: "EURC",
      name: "EURC",
      decimals: 6,
    },
  ],
  4663: [
    {
      address: "0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73",
      symbol: "WETH",
      name: "Wrapped Ether",
      decimals: 18,
    },
    {
      address: "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168",
      symbol: "USDG",
      name: "Global Dollar",
      decimals: 6,
    },
    {
      address: "0xf44702b17d9abD53815F703e772F35E9c71A53af",
      symbol: "RAXOL",
      name: "Raxol",
      decimals: 18,
    },
  ],
  5042: [
    {
      address: "0x3600000000000000000000000000000000000000",
      symbol: "USDC",
      name: "USDC",
      decimals: 6,
    },
    {
      address: "0xbEf5f6d51CB62b58e6A8f77868681825C6fe21c1",
      symbol: "EURC",
      name: "EURC",
      decimals: 6,
    },
  ],
  100: [
    {
      address: "0x420CA0f9B9b604cE0fd9C18EF134C705e5Fa3430",
      symbol: "EURe",
      name: "Monerium EURe",
      decimals: 18,
    },
  ],
};

function addressesBySymbol(symbol: string): Readonly<Partial<Record<ChainId, string>>> {
  const addresses: Partial<Record<ChainId, string>> = {};
  for (const chainId of SUPPORTED_CHAIN_IDS) {
    const token = TOKENS[chainId].find((candidate) => candidate.symbol === symbol);
    if (token) addresses[chainId] = token.address;
  }
  return addresses;
}

/** WETH addresses on chains where the registry knows a WETH deployment. */
export const WETH_ADDRESSES = addressesBySymbol("WETH");

/** Native USDC addresses on chains where the registry knows a USDC deployment. */
export const USDC_ADDRESSES = addressesBySymbol("USDC");

/** Bridged USDC (USDC.e) contracts recognized by {@link tradedToken} outside {@link TOKENS}. */
export const USDC_E_ADDRESSES = Object.freeze({
  10: "0x7F5c764cBc14f9669B88837ca1490cCa17c31607",
  137: "0x2791Bca1f2de4661ED88A30C99A7a9449Aa84174",
  42161: "0xFF970A61A04b1cA14834A43f5dE4533eBDDB5CC8",
} as const);

/** USDG addresses on chains where the registry knows a USDG deployment. */
export const USDG_ADDRESSES = addressesBySymbol("USDG");

function immutableLookup<T>(
  entries: readonly (readonly [string, T])[],
): Readonly<Record<string, T | undefined>> {
  return Object.freeze(
    Object.assign(
      Object.create(null) as Record<string, T | undefined>,
      Object.fromEntries(entries),
    ),
  );
}

/** Token decimals by lowercase EVM address, derived from {@link TOKENS}. */
export const TOKEN_DECIMALS = immutableLookup(
  Object.values(TOKENS)
    .flat()
    .map((token): [string, number] => [token.address.toLowerCase(), token.decimals]),
);

const TOKEN_SYMBOL_BY_ADDRESS = immutableLookup(
  Object.values(TOKENS)
    .flat()
    .map((token): [string, string] => [token.address.toLowerCase(), token.symbol]),
);

/** Resolve EVM token decimals by address, defaulting unknown tokens to 18. */
export function getTokenDecimals(tokenAddress: string): number {
  return TOKEN_DECIMALS[tokenAddress.toLowerCase()] ?? 18;
}

/** Resolve an EVM token by address across chains, with a safe unknown fallback. */
export function getTokenInfoByAddress(address: string): { symbol: string; decimals: number } {
  if (!address) return { symbol: "?", decimals: 18 };
  const normalized = address.toLowerCase();
  return {
    symbol: TOKEN_SYMBOL_BY_ADDRESS[normalized] ?? address.slice(0, 6),
    decimals: TOKEN_DECIMALS[normalized] ?? 18,
  };
}

/**
 * Resolve metadata only when the address is registered on the named chain.
 * Tron addresses and Canton instrument ids remain case-sensitive; unknown
 * chains and deployments return `undefined` rather than fabricating a symbol
 * or precision.
 */
export function getTokenInfoForChain(
  address: string,
  chainId: number,
): Pick<TokenInfo, "symbol" | "decimals"> | undefined {
  if (!address) return undefined;
  const token = registeredToken(chainId, address);
  return token && { symbol: token.symbol, decimals: token.decimals };
}

function registeredToken(chainId: number, address: string): TokenInfo | undefined {
  if (isTronChainId(chainId)) return TRON_TOKENS_BY_ADDRESS[address];
  if (isCantonDestinationChainId(chainId)) {
    return address === CANTON_COIN.address ? CANTON_COIN : undefined;
  }
  return isChainId(chainId) ? findTokenByAddress(chainId, address) : undefined;
}

type ListedToken = Pick<TokenInfo, "address" | "symbol" | "decimals" | "longTail">;

const bridgedUsdc = (address: string): ListedToken => ({ address, symbol: "USDC_E", decimals: 6 });

/**
 * What trades but is not in {@link TOKENS}, which also feeds balances and pickers: bridged USDC
 * (`USDC_E` on the wire, `USDC` on its contract), and the payouts no registry chain lists.
 */
const UNREGISTERED_TOKENS: readonly (readonly [chainId: number, token: ListedToken])[] = [
  [10, bridgedUsdc(USDC_E_ADDRESSES[10])],
  [137, bridgedUsdc(USDC_E_ADDRESSES[137])],
  [42161, bridgedUsdc(USDC_E_ADDRESSES[42161])],
  ...SUPPORTED_CHAIN_IDS.filter((id) => CHAIN_NATIVE_CURRENCY[id] === "ETH").map(
    (id) => [id, { address: NATIVE_ETH_ASSET_ID, symbol: "ETH", decimals: 18 }] as const,
  ),
  [BITCOIN_MAINNET_CHAIN_ID, { address: "native", symbol: "BTC", decimals: 8 }],
  [SOLANA_MAINNET_CHAIN_ID, { address: "native", symbol: "SOL", decimals: 9 }],
  [
    SOLANA_MAINNET_CHAIN_ID,
    { address: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", symbol: "USDC", decimals: 6 },
  ],
];

/**
 * The token this client trades at `address` on `chainId`, on either side of a trade. Given what a
 * server states about it, `undefined` unless the symbol and the decimals are that token's too.
 */
export function tradedToken(
  chainId: number,
  address: string,
  stated?: { readonly symbol: string; readonly decimals: number | null },
): ListedToken | undefined {
  const spelled = (value: string) => (isChainId(chainId) ? value.toLowerCase() : value);
  const token =
    registeredToken(chainId, address) ??
    UNREGISTERED_TOKENS.find(
      ([id, entry]) => id === chainId && spelled(entry.address) === spelled(address),
    )?.[1];
  return !stated || (stated.symbol === token?.symbol && stated.decimals === token.decimals)
    ? token
    : undefined;
}

/** Find a registry token by its case-sensitive wire symbol. */
export function findTokenBySymbol(chainId: ChainId, symbol: string): TokenInfo | undefined {
  return TOKENS[chainId].find((token) => token.symbol === symbol);
}

/** Find an EVM registry token by its case-insensitive address. */
export function findTokenByAddress(chainId: ChainId, address: string): TokenInfo | undefined {
  const normalized = address.toLowerCase();
  return TOKENS[chainId].find((token) => token.address.toLowerCase() === normalized);
}
