export function CompletedPrerequisite({
  receipt,
  wallet,
  peerFailed,
}: {
  receipt: string;
  wallet: string;
  peerFailed?: boolean;
}) {
  return (
    <section className="send-review" aria-label="Completed prerequisite">
      <h4>Route complete</h4>
      <p className="send-review__mono">Route receipt: {receipt}</p>
      {peerFailed && <p role="alert">No deposit. USDC is in your wallet. Get a new estimate.</p>}
      <p>USDC ready in {wallet}. Peer steps are separate.</p>
    </section>
  );
}
