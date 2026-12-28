import type { ComponentProps } from "react";
import { LookContext } from "../hooks/useLook.js";
import { SwapPanel } from "../pages/trade/SwapPanel.js";

/** The swap panel in a Candidate D frame, without the rest of Trade. */
export const SwapPanelD = (props: ComponentProps<typeof SwapPanel>) => (
  <LookContext value="candidate-d">
    <SwapPanel {...props} />
  </LookContext>
);
