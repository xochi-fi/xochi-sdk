// @vitest-environment jsdom

/**
 * RecipientChip's identicon moved into the shared AddressMark. The round mark
 * must stay byte-identical to the inline gradient it replaced: these strings
 * are RecipientChip's static markup as rendered on main before the move.
 */

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ResolvedRecipient } from "../../lib/recipient/index.js";
import { RecipientChip } from "./RecipientChip.js";

const CASES: readonly { recipient: ResolvedRecipient; markup: string }[] = [
  {
    recipient: {
      kind: "address",
      input: "0x1091aBcDeF0123456789aBcDeF0123456789B4c8",
      address: "0x1091aBcDeF0123456789aBcDeF0123456789B4c8",
    },
    markup:
      '<span class="send-recipient"><span class="send-identicon" aria-hidden="true" style="background:conic-gradient(from 86deg, hsl(86 60% 45%) 25%, hsl(186 65% 68%) 0 50%, hsl(86 60% 45%) 0 75%, hsl(186 65% 68%) 0)"></span><span><small title="0x1091aBcDeF0123456789aBcDeF0123456789B4c8">0x1091…B4c8</small></span></span>',
  },
  {
    recipient: {
      kind: "ens",
      input: "alice.eth",
      name: "alice.eth",
      address: "0xF1C3a1b2c3d4e5f60718293a4b5c6d7e8f90096d",
    },
    markup:
      '<span class="send-recipient"><span class="send-identicon" aria-hidden="true" style="background:conic-gradient(from 178deg, hsl(178 60% 45%) 25%, hsl(278 65% 68%) 0 50%, hsl(178 60% 45%) 0 75%, hsl(278 65% 68%) 0)"></span><span><strong>alice.eth</strong><small title="0xF1C3a1b2c3d4e5f60718293a4b5c6d7e8f90096d">0xF1C3…096d</small></span></span>',
  },
];

describe("RecipientChip", () => {
  it.each(CASES)(
    "renders the round identicon as before ($recipient.input)",
    ({ recipient, markup }) => {
      expect(renderToStaticMarkup(<RecipientChip recipient={recipient} />)).toBe(markup);
    },
  );
});
