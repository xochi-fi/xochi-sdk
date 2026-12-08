/**
 * Browser harness for Candidate D's Activity route (`chainRoute.browser.test.tsx`):
 * the real `ChainRoute` and `ActivityTips` in an Activity row as the feed
 * draws it (a toggle button), inside the Activity panel so the look's sheets
 * apply. Bundled with esbuild; never shipped (`src/test` is not built).
 * `window.toggles` counts the row's clicks, so a tap on the route can be
 * shown not to open the row.
 */

import { createRoot } from "react-dom/client";
import { CHAIN_ICONS } from "../assets/chains/index.js";
import { ActivityTips, ChainRoute } from "../components/ChainRoute.js";

declare global {
  interface Window {
    toggles: number;
  }
}

window.toggles = 0;

function Row() {
  return (
    <div id="w-panel-activity" role="tabpanel" className="widget-panel">
      <ActivityTips>
        <div className="activity-feed" aria-live="polite" aria-label="Activity feed">
          <div className="activity-row-wrapper">
            <button
              type="button"
              className="activity-row"
              onClick={() => {
                window.toggles += 1;
              }}
            >
              <div className="activity-details">
                <div className="activity-main">
                  <span className="activity-action">Swap</span>
                  <ChainRoute
                    from={{ name: "Base", icon: CHAIN_ICONS[8453] }}
                    to={{ name: "Arbitrum", icon: CHAIN_ICONS[42161] }}
                  />
                </div>
                <div className="activity-tokens">12.3456 USDC → 12.3 USDC</div>
              </div>
            </button>
          </div>
        </div>
      </ActivityTips>
    </div>
  );
}

const root = document.getElementById("root");
if (root === null) throw new Error("no #root");
createRoot(root).render(<Row />);
