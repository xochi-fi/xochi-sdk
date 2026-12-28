/**
 * Only `useLook.ts` reads the deployment's look. A frame may ask for another
 * one, so a component that reads the deployment's draws two looks on one page.
 */

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

const SRC = join(process.cwd(), "src");
const READS =
  /\bWIDGET_LOOK\b|\bEMBED_PRESENTATIONS\b|\bwidgetLook\(|\bdataset\.look\b|["']data-look/;

it("lets no component read the deployment's look past useLook", () => {
  const readers = readdirSync(SRC, { recursive: true, encoding: "utf8" })
    .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$|^test\/|\/harness\.tsx$/.test(file))
    .filter((file) => READS.test(readFileSync(join(SRC, file), "utf8")));
  // config.ts resolves it; look.ts names it and marks <html>.
  expect(readers.sort()).toEqual(["config.ts", "hooks/useLook.ts", "look.ts"]);
});
