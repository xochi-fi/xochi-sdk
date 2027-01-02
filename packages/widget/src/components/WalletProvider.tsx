import { useEffect, type ReactNode } from "react";
import { WagmiProvider, useAccount } from "wagmi";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RainbowKitProvider, darkTheme, lightTheme, type Locale } from "@rainbow-me/rainbowkit";
import { config, createWagmiConfig } from "../wagmi.js";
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

// RainbowKit stores the bare mobile pairing URI without its query. The sign
// client appends /wc?requestId=… to that value on every request, which only
// works for named wallet links. Keep those links intact for stepwise signing.
function WalletConnectRedirect() {
  const { status, connector } = useAccount();
  useEffect(() => {
    if (status !== "connected" || connector?.type !== "walletConnect") return;
    const key = "WALLETCONNECT_DEEPLINK_CHOICE";
    try {
      const raw = window.localStorage.getItem(key);
      if (!raw) return;
      const href = (JSON.parse(raw) as { href?: unknown } | null)?.href;
      if (typeof href === "string" && /^wc:/i.test(href)) window.localStorage.removeItem(key);
    } catch {
      // Storage can be blocked in an iframe or contain an unreadable record.
    }
  }, [status, connector?.type, connector?.uid]);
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
        <RainbowKitProvider locale={"en" as Locale} theme={RAINBOW_THEMES[resolvedTheme]}>
          {children}
        </RainbowKitProvider>
      </QueryClientProvider>
    </WagmiProvider>
  );
}
