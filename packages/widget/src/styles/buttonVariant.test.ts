import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// `.btn` sets no background or colour; only a variant does. A bare `btn` (or
// `btn btn--sm`) falls back to the browser's own button: white in dark mode.

const SRC = fileURLToPath(new URL("..", import.meta.url));
const VARIANTS = /\bbtn--(primary|secondary|ghost|success)\b/;

const sources = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === "test" ? [] : sources(path);
    return /\.tsx$/.test(name) && !/\.test\.tsx$/.test(name) ? [path] : [];
  });

describe("btn classes", () => {
  it("name a colour variant wherever they are used", () => {
    const bare = sources(SRC).flatMap((file) =>
      [...readFileSync(file, "utf8").matchAll(/className="(btn(?: [^"]*)?)"/g)]
        .filter(([, classes]) => !VARIANTS.test(classes))
        .map(([match]) => `${file.slice(SRC.length)}: ${match}`),
    );
    expect(bare).toEqual([]);
  });
});
