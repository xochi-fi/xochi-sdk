/** Mobile web cannot complete Peer Buy; callers can narrow further, never override this gate. */
export function isPeerMobileWeb(): boolean {
  if (typeof navigator === "undefined") return false;
  return (
    /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)
  );
}
export function isPeerEmbedded(): boolean {
  return typeof window !== "undefined" && window.parent !== window;
}

const PEER_INIT_WAIT_MS = 1_000;

/** A Peer initialization event is a hint. Read the actual bridge every time. */
export function waitForPeerInitialization(available: () => boolean): Promise<void> {
  if (typeof window === "undefined" || isPeerEmbedded() || available()) return Promise.resolve();
  return new Promise((resolve) => {
    const initialized = () => {
      if (available()) finish();
    };
    const finish = () => {
      clearTimeout(timer);
      window.removeEventListener("peer#initialized", initialized);
      resolve();
    };
    const timer = setTimeout(finish, PEER_INIT_WAIT_MS);
    window.addEventListener("peer#initialized", initialized);
    initialized();
  });
}
