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
            <div className="trade-header">
              <div className="cd-segments" role="radiogroup" aria-label="Settlement privacy">
                <button type="button" className="cd-segment" role="radio" aria-checked="true">
                  <span className="cd-segment__copy">
                    <span>Public</span>
                    <span className="cd-segment__hint" aria-hidden="true">
                      Visible
                    </span>
                  </span>
                </button>
              </div>
              <div className="header-actions">
                <FirstRunGuide
                  address="0x1111111111111111111111111111111111111111"
                  progress={{ connected: true, proven: false, swapped: false, received: false }}
                  stealth
                  onOpenTrust={() => undefined}
                />
              </div>
            </div>
            <div className="trust-order-row" role="group" aria-label="Order">
              <span className="trust-row-wrap">
                <button type="button" className="trust-row" aria-label="Trust: no proof">
                  <span className="trust-row__key">Trust:</span>
                  <span className="trust-row__word">Prove</span>
                </button>
              </span>
            </div>
            <p className="type-btn__meta" role="status">
              Recipient and amount visible
            </p>
          </div>
        </div>
      </div>
    </div>
  </main>,
);
