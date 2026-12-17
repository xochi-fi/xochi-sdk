// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const camera = vi.hoisted(() => {
  const getUserMedia = vi.fn();
  Object.assign(globalThis, {
    BarcodeDetector: class {
      async detect() {
        return [];
      }
    },
  });
  Object.defineProperty(globalThis.navigator, "mediaDevices", {
    configurable: true,
    value: { getUserMedia },
  });
  return { getUserMedia };
});

import { ScanRecipient } from "./ScanRecipient.js";

beforeEach(() => {
  camera.getUserMedia.mockReset();
  camera.getUserMedia.mockReturnValue(new Promise(() => undefined));
});

afterEach(cleanup);

describe("ScanRecipient camera consent", () => {
  it("renders and rerenders without requesting camera permission", () => {
    const { rerender } = render(<ScanRecipient onScan={() => undefined} />);

    const scan = screen.getByRole("button", { name: "Scan recipient QR code with camera" });
    expect(scan.textContent).toContain("Scan QR");
    expect(scan.classList.contains("send-secondary")).toBe(true);
    expect(scan.classList.contains("send-icon-button")).toBe(true);
    expect(camera.getUserMedia).not.toHaveBeenCalled();

    rerender(<ScanRecipient onScan={() => undefined} />);
    expect(camera.getUserMedia).not.toHaveBeenCalled();
  });

  it("shows purpose and a non-camera alternative before an explicit camera request", async () => {
    render(<ScanRecipient onScan={() => undefined} />);
    const scan = screen.getByRole("button", { name: "Scan recipient QR code with camera" });

    scan.focus();
    expect(document.activeElement).toBe(scan);
    fireEvent.click(scan);

    expect(camera.getUserMedia).not.toHaveBeenCalled();
    expect(
      screen.getByText(
        "Use your camera to scan a recipient QR code. You can enter or paste the recipient instead.",
      ),
    ).toBeTruthy();
    const start = screen.getByRole("button", { name: "Start camera to scan recipient QR code" });
    await waitFor(() => expect(document.activeElement).toBe(start));

    fireEvent.click(start);
    expect(camera.getUserMedia).toHaveBeenCalledTimes(1);
    expect(camera.getUserMedia).toHaveBeenCalledWith({
      video: { facingMode: "environment" },
    });
    expect(screen.getByRole("status").textContent).toContain("Waiting for camera permission");
  });

  it("returns focus to the labelled scan action when consent is cancelled", async () => {
    render(<ScanRecipient onScan={() => undefined} />);
    const scan = screen.getByRole("button", { name: "Scan recipient QR code with camera" });
    fireEvent.click(scan);
    const cancel = screen.getByRole("button", { name: "Cancel camera scan" });
    fireEvent.click(cancel);

    await waitFor(() => expect(document.activeElement).toBe(scan));
    expect(camera.getUserMedia).not.toHaveBeenCalled();
  });

  it("stops a camera stream that arrives after the request is cancelled", async () => {
    let provide: ((stream: MediaStream) => void) | undefined;
    camera.getUserMedia.mockReturnValue(
      new Promise<MediaStream>((resolve) => {
        provide = resolve;
      }),
    );
    const stop = vi.fn();
    render(<ScanRecipient onScan={() => undefined} />);

    fireEvent.click(screen.getByRole("button", { name: "Scan recipient QR code with camera" }));
    fireEvent.click(screen.getByRole("button", { name: "Start camera to scan recipient QR code" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel camera scan" }));
    provide?.({ getTracks: () => [{ stop }] } as unknown as MediaStream);

    await waitFor(() => expect(stop).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("status")).toBeNull();
  });
});
