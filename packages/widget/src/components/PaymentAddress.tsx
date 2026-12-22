import { useState } from "react";

export function PaymentAddress({ address }: { address: string }) {
  const [feedback, setFeedback] = useState("");
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(address);
      setFeedback("Copied");
    } catch {
      setFeedback("Select the address to copy it.");
    }
  };

  return (
    <details className="stealth-claim-address">
      <summary>Payment details</summary>
      <span>One-time address</span>
      <code className="stealth-claim-addr">{address}</code>
      <button type="button" className="send-secondary" onClick={() => void copy()}>
        Copy address
      </button>
      <span role="status">{feedback}</span>
    </details>
  );
}
