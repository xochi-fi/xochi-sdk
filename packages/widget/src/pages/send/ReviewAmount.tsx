import { useLayoutEffect, useRef } from "react";

/**
 * The exact figure, on one line. It is set smaller (`data-long`, send.css) only
 * where it is wider than its line at its normal size: measured, since the glyphs
 * and the frame both vary.
 */
export function ReviewAmount({ text }: { text: string }) {
  const ref = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const figure = ref.current;
    if (!figure?.parentElement) return;
    const fit = (): void => {
      delete figure.dataset.long;
      if (figure.scrollWidth > figure.clientWidth) figure.dataset.long = "";
    };
    fit();
    // A webfont changes the glyphs without resizing the line.
    void document.fonts?.ready.then(fit);
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(fit);
    observer?.observe(figure.parentElement);
    return () => observer?.disconnect();
  }, [text]);
  return (
    <b className="send-review__amount" ref={ref}>
      {text}
    </b>
  );
}
