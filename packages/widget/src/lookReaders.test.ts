/**
 * Only `useLook.ts` reads the deployment's look, and only `Trade` resolves the
 * frame's. A frame may ask for another look than the deployment's, so a
 * component that reads the deployment's draws two looks on one page.
 */

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

const SRC = join(process.cwd(), "src");
const READS =
  /\bWIDGET_LOOK\b|\bEMBED_PRESENTATIONS\b|\bframeLook\b|\bwidgetLook\s*(\(|as\b)|\bdataset\s*(\??\.\s*look\b|(\?\.)?\[)|["'`]data-look/;

it("lets no component read the deployment's look past useLook", () => {
  const readers = readdirSync(SRC, { recursive: true, encoding: "utf8" })
    .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$|^test\/|\/harness\.tsx$/.test(file))
    .filter((file) => READS.test(readFileSync(join(SRC, file), "utf8")));
  // config.ts resolves it; look.ts names it and marks <html>; Trade provides the frame's.
  expect(readers.sort()).toEqual(["config.ts", "hooks/useLook.ts", "look.ts", "pages/Trade.tsx"]);
});

it.each([
  "const look = frameLook(undefined);",
  'import { frameLook as look } from "./useLook.js";',
  'import { widgetLook as deployed } from "../config.js";',
  "const look = widgetLook();",
  'const look = document.documentElement.dataset["look"];',
  "const look = root?.dataset?.look;",
])("sees %s", (line) => {
  expect(line).toMatch(READS);
});
