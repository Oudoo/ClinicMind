import { readdirSync, readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * A file that runs on the server must not take a plain value (a text, a number, a list) from a
 * file marked "use client". The server does not get the value: it gets a reference to that file's
 * script, and whatever is rendered with it waits in the browser for that script. In the page's
 * <head> that wait made React lose its place while taking the page over (its error 418, then the
 * whole page drawn again) whenever the script arrived after the others: the sign-in page's script
 * error on the live site. Values shared by both sides live in a file with no "use client"
 * (src/lib/theme.ts holds the two scripts written into pages as text).
 */
const SRC = path.resolve(__dirname, "../..");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "__tests__" || entry.name === "test" ? [] : sourceFiles(full);
    return /\.tsx?$/.test(entry.name) && !/\.(test|spec|d)\.tsx?$/.test(entry.name) ? [full] : [];
  });
}

const isClient = (source: string) => /^\s*(["'])use client\1/.test(source);

function resolve(spec: string, from: string): string | null {
  const base = spec.startsWith("@/") ? path.join(SRC, spec.slice(2)) : spec.startsWith(".") ? path.resolve(path.dirname(from), spec) : null;
  if (!base) return null;
  return [`${base}.ts`, `${base}.tsx`, path.join(base, "index.ts"), path.join(base, "index.tsx")].find((file) => existsSync(file)) ?? null;
}

describe("values shared between the server and the browser", () => {
  const files = sourceFiles(SRC);
  const sources = new Map(files.map((file) => [file, readFileSync(file, "utf8")]));

  it("no server file takes a plain value from a file marked \"use client\"", () => {
    const taken: string[] = [];
    for (const [file, source] of sources) {
      if (isClient(source)) continue;
      for (const match of source.matchAll(/import\s+(type\s+)?\{([^}]*)\}\s+from\s+["']([^"']+)["']/g)) {
        if (match[1]) continue;
        const target = resolve(match[3]!, file);
        if (!target || !isClient(sources.get(target) ?? "")) continue;
        for (const part of match[2]!.split(",")) {
          const name = part.trim().split(/\s+as\s+/)[0]!.trim();
          if (!name || name.startsWith("type ")) continue;
          // Components are written with a capital first letter; anything else is a value or a function.
          if (/^[a-z]/.test(name) || /^[A-Z0-9_]+$/.test(name)) taken.push(`${path.relative(SRC, file)} takes ${name} from ${path.relative(SRC, target)}`);
        }
      }
    }
    expect(taken).toEqual([]);
  });

  it("the scripts written into pages as text come from a file with no \"use client\"", () => {
    const theme = sources.get(path.join(SRC, "lib/theme.ts")) ?? "";
    expect(theme).not.toBe("");
    expect(isClient(theme)).toBe(false);
    for (const [file, source] of sources) {
      if (!source.includes("dangerouslySetInnerHTML") || isClient(source)) continue;
      // What a server file writes into a page as markup or script: its text must not come from a browser-side file.
      for (const match of source.matchAll(/__html:\s*(\w+)\b/g)) {
        const name = match[1]!;
        const imported = [...source.matchAll(/import\s+\{([^}]*)\}\s+from\s+["']([^"']+)["']/g)].find((m) => m[1]!.split(",").some((p) => p.trim().split(/\s+as\s+/).pop()!.trim() === name));
        if (!imported) continue;
        const target = resolve(imported[2]!, file);
        expect(target && isClient(sources.get(target) ?? ""), `${path.relative(SRC, file)}: ${name}`).toBeFalsy();
      }
    }
  });
});
