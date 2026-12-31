import { defineConfig } from "vitest/config";

/**
 * The behaviour suites that render markup the look changes (the section bar,
 * the swap card, its pickers, recipient and quote rows; README "Look"), run a
 * second time as a staging build in `look: "candidate-d"`
 * (`src/test/lookCandidateD.ts`). Each asks `src/test/look.ts` for the look's
 * names where the markup differs, so one test holds the behaviour in both.
 *
 * Not here, and why (each checked by running it under the Candidate D setup):
 *   - suites that configure the widget themselves (the Candidate D suites,
 *     the look gate): one configuration per document;
 *   - widgetTabs: it asserts classic's bar (Trade / Send / Activity and
 *     Trade's own mode tablist); Candidate D's bar is candidateDLook.test.tsx;
 *   - routeCheck, embedDefaults, embedPolicy, pickerHoldings: they drive
 *     classic's separate network button and token modal from the inside
 *     ("On Base - Change network", its chain and token rows); Candidate D's
 *     picker is held by TokenPicker.test.tsx, the picker fixture and layout
 *     suites, and the ported zkMoneyTag and stealthDestinations here;
 *   - recoveryHistory, rampRecoveryNarrowing and src/ramp: they fail under a
 *     staging build in classic too (the Peer environment changes their rails
 *     and recovery), so a staging Candidate D run cannot hold them; Ramp's
 *     markup in the look (its app row and picker) is held by the Candidate D
 *     suites and frameLook.test.tsx;
 *   - every other unit suite renders nothing that follows the configured
 *     look: a component given `look` (QuoteDetails, TokenSelector,
 *     RecipientSheet) renders the look its test passes.
 * In the Candidate D run, `lookCandidateD.ts` checks that each file here
 * rendered the look's markup at least once; the few whose components keep
 * one markup in both looks (the flow modal) are named there; Activity's route
 * differs in the look, but the suite that renders it (flowCapture) asserts no route.
 */
export const LOOK_SUITES = [
  "src/pages/send/sendPanel.test.tsx",
  "src/pages/trade/heldSend.test.tsx",
  "src/components/swap-flow/swapPayee.test.tsx",
  "src/pages/trade/frameLayout.test.tsx",
  "src/pages/trade/tradeHierarchy.test.tsx",
  "src/pages/trade/shieldedReceipt.test.tsx",
  "src/pages/trade/privacyDecision.test.tsx",
  "src/pages/trade/transferRestore.test.tsx",
  "src/pages/trade/legInvalidation.test.tsx",
  "src/pages/trade/flipStability.test.tsx",
  "src/pages/trade/exactOutputFlip.test.tsx",
  "src/pages/trade/receiptHonesty.test.tsx",
  "src/pages/trade/priceLiveness.test.tsx",
  "src/pages/trade/embedCodes.test.tsx",
  "src/pages/trade/amountFit.test.tsx",
  "src/pages/trade/insufficientBalance.test.tsx",
  "src/pages/trade/tradeSlider.test.tsx",
  "src/pages/trade/mayHaveMoved.test.tsx",
  "src/pages/trade/notSentPanel.test.tsx",
  "src/pages/trade/settlementAuthority.test.tsx",
  "src/pages/trade/wrongChain.test.tsx",
  "src/pages/trade/signRefusal.test.tsx",
  "src/pages/trade/pairGating.test.tsx",
  "src/pages/trade/flowDisclosure.test.tsx",
  "src/pages/trade/executionProof.test.tsx",
  "src/pages/trade/flowCapture.test.tsx",
  "src/pages/trade/zkMoneyTag.test.tsx",
  "src/pages/trade/stealthDestinations.test.tsx",
  "src/pages/trade/stealthSignOnce.test.tsx",
  "src/pages/trade/lossAtConfirm.test.tsx",
];

// `npm test`: unit tests. The credential-proof suite (*.anvil.test.ts: anvil,
// ERC-8262 deploy scripts, bb.js) runs only under `npm run test:anvil`, and the
// layout suite (*.browser.test.tsx: Playwright's Chromium) under `npm run test:browser`.
export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: "classic",
          globals: true,
          environment: "node",
          include: ["src/**/*.test.ts", "src/**/*.test.tsx"],
          exclude: ["node_modules/**", "src/**/*.anvil.test.{ts,tsx}", "src/**/*.browser.test.tsx"],
          // No real network in unit tests: src/test/noNetwork.ts says why.
          setupFiles: ["./src/test/noNetwork.ts"],
        },
      },
      {
        test: {
          name: "candidate-d",
          globals: true,
          environment: "node",
          include: LOOK_SUITES,
          setupFiles: ["./src/test/noNetwork.ts", "./src/test/lookCandidateD.ts"],
        },
      },
    ],
  },
});
