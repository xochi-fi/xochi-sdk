// @vitest-environment jsdom

import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { AppearanceSection } from "./AppearanceSection.js";
import { backdropClashes, backdropTone } from "./previewModel.js";

const HINT = /does not suit the theme/;

afterEach(cleanup);

describe("the host's ground and the preview background", () => {
  it("reads each backdrop as a light or a dark page", () => {
    expect(backdropTone({ kind: "light", custom: "#000000" })).toBe("light");
    expect(backdropTone({ kind: "checker", custom: "#000000" })).toBe("light");
    expect(backdropTone({ kind: "dark", custom: "#ffffff" })).toBe("dark");
    expect(backdropTone({ kind: "custom", custom: "#111114" })).toBe("dark");
    expect(backdropTone({ kind: "custom", custom: "#f6f3ee" })).toBe("light");
  });

  it("flags a light widget on a dark page and a dark one on a light page, never auto", () => {
    const dark = { kind: "dark", custom: "" } as const;
    const light = { kind: "light", custom: "" } as const;
    expect(backdropClashes("light", dark)).toBe(true);
    expect(backdropClashes("dim", light)).toBe(true);
    expect(backdropClashes("contrast", light)).toBe(true);
    expect(backdropClashes("light", light)).toBe(false);
    expect(backdropClashes("dim", dark)).toBe(false);
    expect(backdropClashes("auto", dark)).toBe(false);
  });

  it("says so under Your page, only while it is on", () => {
    const props = { theme: "light", onTheme: () => {}, onGround: () => {} } as const;
    const { rerender } = render(<AppearanceSection {...props} ground="host" backdropClashes />);
    expect(screen.getByText(HINT)).toBeTruthy();
    rerender(<AppearanceSection {...props} ground="frame" backdropClashes />);
    expect(screen.queryByText(HINT)).toBeNull();
    rerender(<AppearanceSection {...props} ground="host" backdropClashes={false} />);
    expect(screen.queryByText(HINT)).toBeNull();
  });
});
