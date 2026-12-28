/**
 * The look of this frame (`look.ts`): the one its URL asks for when the
 * deployment admits it, else the deployment's. `Trade` sets it once and every
 * component reads it here. Nothing else reads the deployment's look
 * (`lookReaders.test.ts`): a frame may show another one.
 */

import { createContext, use } from "react";
import type { EmbedPresentation } from "@xochi/widget-lib";
import { EMBED_PRESENTATIONS, WIDGET_LOOK } from "../config.js";
import { resolveEmbedWidgetLook, type WidgetLook } from "../look.js";

export const LookContext = createContext<WidgetLook | null>(null);

export const frameLook = (presentation: EmbedPresentation | undefined): WidgetLook =>
  resolveEmbedWidgetLook(presentation, { allowed: EMBED_PRESENTATIONS, defaultLook: WIDGET_LOOK });

/** This frame's look; the deployment's for a component rendered without `Trade`. */
export const useLook = (): WidgetLook => use(LookContext) ?? frameLook(undefined);
