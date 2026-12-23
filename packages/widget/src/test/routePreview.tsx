/** Local visual evidence harness. All provider and Xochi calls use in-memory implementations. */
import { useState } from "react";
import { createRoot } from "react-dom/client";
import type { RampAction } from "@xochi/client";
import { RampRouteSteps } from "../ramp/route/RampRouteSteps.js";
import { routeHarness, ROUTE_RECEIVED } from "./routePort.js";
import "../index.css";

const h = await routeHarness();
h.driver.now = Date.now();
if (new URLSearchParams(location.search).has("failure")) h.driver.failQuote = true;
function Preview() {
  const [snapshot, setSnapshot] = useState(h.snapshot);
  const [pending, setPending] = useState<RampAction>();
  async function action(action: RampAction) {
    setPending(action);
    try {
      const context = (revision: string) => ({
        expected_revision: revision,
        idempotency_key: crypto.randomUUID(),
      });
      const offered = snapshot.xochi
        ? snapshot
        : await h.client.offerRoute(snapshot.operation_id, context(snapshot.revision));
      setSnapshot(
        await h.client.recover(offered.operation_id, "xochi", action, context(offered.revision)),
      );
    } finally {
      setPending(undefined);
    }
  }
  return (
    <main style={{ maxWidth: 460, margin: "auto", padding: 16 }}>
      <p>Trade / Buy · In-memory preview</p>
      <RampRouteSteps
        snapshot={snapshot}
        preview={h.leg.preview(snapshot.operation_id)}
        rail={{ id: "revolut", label: "Revolut" }}
        received={ROUTE_RECEIVED}
        target={{ symbol: "USDT", chainId: 1 }}
        mode="Public"
        pending={pending}
        onAction={(a) => void action(a)}
      />
    </main>
  );
}
createRoot(document.getElementById("root")!).render(<Preview />);
