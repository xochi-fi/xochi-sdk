import { createRoot } from "react-dom/client";
import { FirstRunGuide } from "../components/FirstRunGuide.js";

const root = document.getElementById("root");
if (root === null) throw new Error("missing first-run harness root");

createRoot(root).render(
  <main className="launch-screen launch-screen--full">
    <div className="widget-panel">
      <div className="trade-card" style={{ width: "min(440px, 100vw)" }}>
        <div className="trade-card__body">
          <div className="trade-settlement">
            <div className="trust-order-row" role="group" aria-label="Order">
              <FirstRunGuide
                address="0x1111111111111111111111111111111111111111"
                progress={{ connected: true, proven: false, swapped: false, received: false }}
                stealth
                onOpenTrust={() => undefined}
              />
              <span className="trust-row-wrap">
                <button type="button" className="trust-row" aria-label="Trust: no proof">
                  <span className="trust-row__key">Trust:</span>
                  <span className="trust-row__word">Prove</span>
                </button>
              </span>
            </div>
          </div>
        </div>
      </div>
    </div>
  </main>,
);
