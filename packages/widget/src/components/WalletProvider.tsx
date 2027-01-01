import { useEffect, type ReactNode } from "react";
import { WagmiProvider, useAccount, type Connector } from "wagmi";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { WalletPickerProvider } from "./WalletPickerProvider.js";
import {
  darkTheme,
  lightTheme,
  type Locale,
  type WalletDetailsParams,
} from "@rainbow-me/rainbowkit";
import { config, createWagmiConfig, WALLETCONNECT_QR_WALLET_ID } from "../wagmi.js";
import { PALETTE } from "../constants.js";
import { useResolvedTheme, type AppTheme } from "../hooks/useTheme.js";
import type { HostConnection } from "@xochi/widget-lib";

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      refetchOnWindowFocus: false,
      retry: 1,
      staleTime: 60_000,
    },
  },
});

const RAINBOW_THEMES = {
  dim: darkTheme({
    accentColor: PALETTE.mutedGold,
    accentColorForeground: PALETTE.obsidian,
    borderRadius: "small",
  }),
  dark: darkTheme({
    accentColor: PALETTE.mutedGoldBright,
    accentColorForeground: PALETTE.obsidian,
    borderRadius: "small",
  }),
  light: lightTheme({
    accentColor: PALETTE.mutedGoldDark,
    accentColorForeground: "#ffffff",
    borderRadius: "small",
  }),
} as const;

interface WalletProviderProps {
  children: ReactNode;
  /** The frame's current theme, or null to follow the stored/system choice. */
  theme?: AppTheme | null;
  /** The embedding page's bridge. Its wallet appears only while one is attached. */
  hostWallet?: HostConnection | null;
}

// RainbowKit records a link before approval. The sign client consults it
// on every request, even if a different wallet later connects in Swap.
// A generic QR connection alone cannot identify the wallet that scanned it.
export function WalletConnectRedirect() {
  const { status, connector } = useAccount();
  useEffect(() => {
    if (status !== "connected" || connector?.type !== "walletConnect") return;
    const key = "WALLETCONNECT_DEEPLINK_CHOICE";
    try {
      const raw = window.localStorage.getItem(key);
      if (!raw) return;
      const choice = JSON.parse(raw) as { href?: unknown; name?: unknown } | null;
      if (typeof choice?.href !== "string") return;
      const { rkDetails }: Connector & Partial<WalletDetailsParams> = connector;
      const differentWallet =
        rkDetails?.isRainbowKitConnector &&
        rkDetails.id !== WALLETCONNECT_QR_WALLET_ID &&
        typeof rkDetails.name === "string" &&
        rkDetails.name.trim() !== "" &&
        typeof choice.name === "string" &&
        choice.name.trim() !== "" &&
        choice.name !== rkDetails.name;
      // A bare pairing URI cannot serve as a signing redirect.
      if (/^wc:/i.test(choice.href) || differentWallet) window.localStorage.removeItem(key);
    } catch {
      // Storage can be blocked in an iframe or contain an unreadable record.
    }
  }, [status, connector]);
  return null;
}

export function WalletProvider({ children, theme = null, hostWallet = null }: WalletProviderProps) {
  const resolvedTheme = useResolvedTheme(theme);
  // The factory caches by bridge identity, including across StrictMode's
  // discarded renders. A detached host never falls back to standalone storage.
  const wagmiConfig = hostWallet === null ? config : createWagmiConfig(hostWallet);

  return (
    <WagmiProvider config={wagmiConfig} reconnectOnMount={hostWallet === null}>
      <QueryClientProvider client={queryClient}>
        <WalletConnectRedirect />
        <WalletPickerProvider locale={"en" as Locale} theme={RAINBOW_THEMES[resolvedTheme]}>
          {children}
        </WalletPickerProvider>
      </QueryClientProvider>
    </WagmiProvider>
  );
}
