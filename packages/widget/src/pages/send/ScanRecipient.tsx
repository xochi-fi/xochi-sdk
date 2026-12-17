import { useCallback, useEffect, useId, useRef, useState } from "react";

type QrDetector = { detect(source: HTMLVideoElement): Promise<{ rawValue: string }[]> };
const Detector = (
  globalThis as typeof globalThis & {
    BarcodeDetector?: new (options: { formats: string[] }) => QrDetector;
  }
).BarcodeDetector;

type CameraPhase = "closed" | "consent" | "requesting" | "scanning" | "error";

export function ScanRecipient({ onScan }: { onScan: (value: string) => void }) {
  const [phase, setPhase] = useState<CameraPhase>("closed");
  const panelId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const start = useRef<HTMLButtonElement>(null);
  const retry = useRef<HTMLButtonElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const stream = useRef<MediaStream | undefined>(undefined);
  const request = useRef(0);
  const restoreFocus = useRef(false);
  const onScanRef = useRef(onScan);
  onScanRef.current = onScan;

  const stop = useCallback((): void => {
    stream.current?.getTracks().forEach((track) => track.stop());
    stream.current = undefined;
    if (video.current) video.current.srcObject = null;
  }, []);

  const close = useCallback((): void => {
    request.current += 1;
    stop();
    restoreFocus.current = true;
    setPhase("closed");
  }, [stop]);

  useEffect(() => {
    if (phase === "consent") start.current?.focus();
    else if (phase === "error") retry.current?.focus();
    else if (phase === "closed" && restoreFocus.current) {
      restoreFocus.current = false;
      trigger.current?.focus();
    }
  }, [phase]);

  // Permission is deliberately requested only in this button handler. Rendering the
  // control, opening its explanation, changing tabs and rerendering cannot reach it.
  const startCamera = (): void => {
    const media = navigator.mediaDevices?.getUserMedia;
    if (!media) {
      setPhase("error");
      return;
    }
    const current = ++request.current;
    setPhase("requesting");
    void media.call(navigator.mediaDevices, { video: { facingMode: "environment" } }).then(
      (next) => {
        if (current !== request.current) {
          next.getTracks().forEach((track) => track.stop());
          return;
        }
        stream.current = next;
        setPhase("scanning");
      },
      () => {
        if (current === request.current) setPhase("error");
      },
    );
  };

  useEffect(() => {
    if (phase !== "scanning" || !Detector || !stream.current || !video.current) return;
    const detector = new Detector({ formats: ["qr_code"] });
    const element = video.current;
    element.srcObject = stream.current;
    let active = true;
    let frame = 0;
    const scan = async () => {
      if (!active) return;
      try {
        const [code] = element.readyState >= 2 ? await detector.detect(element) : [];
        if (!active) return;
        if (code?.rawValue) {
          request.current += 1;
          stop();
          restoreFocus.current = true;
          setPhase("closed");
          onScanRef.current(code.rawValue.trim());
          return;
        }
        frame = requestAnimationFrame(() => void scan());
      } catch {
        if (active) {
          stop();
          setPhase("error");
        }
      }
    };
    void scan();
    return () => {
      active = false;
      cancelAnimationFrame(frame);
    };
  }, [phase, stop]);

  useEffect(
    () => () => {
      request.current += 1;
      stop();
    },
    [stop],
  );

  const policy = document as Document & {
    permissionsPolicy?: { allowsFeature(name: string): boolean };
    featurePolicy?: { allowsFeature(name: string): boolean };
  };
  const cameraAllowed = (policy.permissionsPolicy ?? policy.featurePolicy)?.allowsFeature("camera");
  if (!Detector || !navigator.mediaDevices?.getUserMedia || cameraAllowed === false) return null;

  const open = phase !== "closed";
  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="send-secondary send-icon-button send-camera-button"
        aria-label={
          open ? "Close recipient QR camera options" : "Scan recipient QR code with camera"
        }
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={() => {
          if (open) close();
          else setPhase("consent");
        }}
      >
        <svg
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          aria-hidden="true"
        >
          {open ? (
            <path d="m6 6 12 12M18 6 6 18" />
          ) : (
            <path d="M9 3H3v6m12-6h6v6M3 15v6h6m12-6v6h-6M3 12h18" />
          )}
        </svg>
        <span>{open ? "Close" : "Scan QR"}</span>
      </button>
      {open && (
        <div className="send-scan" id={panelId}>
          {phase === "consent" ? (
            <div className="send-scan__panel">
              <p>
                Use your camera to scan a recipient QR code. You can enter or paste the recipient
                instead.
              </p>
              <div className="send-scan__actions">
                <button
                  ref={start}
                  type="button"
                  className="send-secondary"
                  aria-label="Start camera to scan recipient QR code"
                  onClick={startCamera}
                >
                  Start camera
                </button>
                <button
                  type="button"
                  className="send-secondary"
                  aria-label="Cancel camera scan"
                  onClick={close}
                >
                  Cancel
                </button>
              </div>
            </div>
          ) : phase === "requesting" ? (
            <div className="send-scan__panel">
              <p role="status">Waiting for camera permission…</p>
              <button
                type="button"
                className="send-secondary"
                aria-label="Cancel camera scan"
                onClick={close}
              >
                Cancel
              </button>
            </div>
          ) : phase === "error" ? (
            <div className="send-scan__panel">
              <p role="status">Camera unavailable. Enter or paste the recipient instead.</p>
              <div className="send-scan__actions">
                <button ref={retry} type="button" className="send-secondary" onClick={startCamera}>
                  Try camera again
                </button>
                <button
                  type="button"
                  className="send-secondary"
                  aria-label="Cancel camera scan"
                  onClick={close}
                >
                  Cancel
                </button>
              </div>
            </div>
          ) : (
            <div className="send-scan__panel">
              <p role="status">Camera on. Point it at the recipient QR code.</p>
              <video
                ref={video}
                aria-label="Camera preview for recipient QR scan"
                autoPlay
                muted
                playsInline
              />
              <button
                type="button"
                className="send-secondary"
                aria-label="Cancel camera scan"
                onClick={close}
              >
                Cancel
              </button>
            </div>
          )}
        </div>
      )}
    </>
  );
}
