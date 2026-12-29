import { useLayoutEffect, useRef, useState } from "react";

export function ReviewName({ name, address }: { name: string; address?: string }) {
  const label = useRef<HTMLElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const [clipped, setClipped] = useState(false);

  useLayoutEffect(() => {
    const el = label.current!;
    const measure = () => setClipped(el.scrollHeight > el.clientHeight + 1);
    measure();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(el);
    void document.fonts?.ready.then(() => {
      if (el.isConnected) measure();
    });
    return () => observer?.disconnect();
  }, [name]);

  return (
    <span className="send-review-name">
      <strong ref={label} aria-hidden={clipped || undefined}>
        {name}
      </strong>
      {clipped && (
        <>
          <button
            type="button"
            className="send-identity"
            aria-haspopup="dialog"
            aria-label={name}
            onClick={() => dialog.current?.showModal()}
          />
          <dialog ref={dialog} className="send-identity-dialog" aria-label={name}>
            <button type="button" aria-label="Back" onClick={() => dialog.current?.close()}>
              ×
            </button>
            <b>{name}</b>
            {address && <span>{address}</span>}
          </dialog>
        </>
      )}
    </span>
  );
}
