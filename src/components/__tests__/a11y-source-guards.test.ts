import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "fs";
import path from "path";

// Source-level guards for accessibility defects found by axe-core / keyboard audits of the running app (each one was a real finding):
//  - a Radix Select trigger is role=combobox, which does NOT take its name from its content, so it needs aria-label / an id a <Label htmlFor> points at
//  - the dark theme's text-on-tint warning colour measured 1.63:1
//  - every layout with repeated navigation offers a skip link
const SRC = path.resolve(__dirname, "..", "..");

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) {
      if (name === "__tests__" || name === "generated" || name === "ui") continue;
      walk(p, out);
    } else if (p.endsWith(".tsx")) out.push(p);
  }
  return out;
}

describe("Select triggers are named", () => {
  it("every <SelectTrigger> in the app has an aria-label or an id (for a Label htmlFor)", () => {
    const missing: string[] = [];
    for (const file of walk(SRC)) {
      const code = readFileSync(file, "utf-8");
      for (const m of code.matchAll(/<SelectTrigger\b[^>]*>/g)) {
        if (!/aria-label(?:ledby)?=|\bid=/.test(m[0])) missing.push(`${path.relative(SRC, file)}: ${m[0].slice(0, 70)}`);
      }
    }
    expect(missing).toEqual([]);
  });
});

describe("dark theme warning text", () => {
  it("--warning-foreground is light (not near-black) in every dark token block", () => {
    const css = readFileSync(path.join(SRC, "app", "globals.css"), "utf-8");
    const values = [...css.matchAll(/--warning-foreground:\s*oklch\(([\d.]+)\s/g)].map((m) => parseFloat(m[1]));
    expect(values.length).toBeGreaterThanOrEqual(4);
    // two light blocks (dark text on a light amber tint) and two dark blocks (light text on a dark amber tint)
    expect(values.filter((l) => l >= 0.8).length).toBeGreaterThanOrEqual(2);
    expect(values.filter((l) => l <= 0.25).length).toBeGreaterThanOrEqual(2);
  });
});

describe("skip link", () => {
  it.each([
    ["app/(crm)/layout.tsx"],
    ["app/(marketing)/layout.tsx"],
  ])("%s renders a SkipLink and a focusable #main-content target", (file) => {
    const code = readFileSync(path.join(SRC, ...file.split("/")), "utf-8");
    expect(code).toMatch(/<SkipLink \/>/);
    expect(code).toMatch(/<main id="main-content" tabIndex=\{-1\}/);
  });
});

describe("payment recording form", () => {
  it("its amount / note fields are named and the row wraps instead of squeezing the amount to nothing", () => {
    const code = readFileSync(path.join(SRC, "components", "bookings", "charge-customer-panel.tsx"), "utf-8");
    expect(code).toMatch(/<Input aria-label="Amount"/);
    expect(code).toMatch(/<Textarea aria-label="Reference note"/);
    expect(code).toMatch(/flex flex-wrap items-end gap-2/);
    expect(code).toMatch(/min-w-\[9rem\]/);
  });
});

describe("keyboard focus indicator", () => {
  // oklch -> linear sRGB -> relative luminance (WCAG 2.x)
  const luminance = (L: number, C: number, hue: number) => {
    const a = C * Math.cos((hue * Math.PI) / 180);
    const b = C * Math.sin((hue * Math.PI) / 180);
    const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
    const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
    const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
    const lin = [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s].map((v) => Math.min(1, Math.max(0, v)));
    return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
  };
  const contrast = (x: number, y: number) => (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
  const css = readFileSync(path.join(SRC, "app", "globals.css"), "utf-8");
  const parse = (v: string) => {
    const m = /oklch\(([\d.]+)\s+([\d.]+)\s+([\d.]+)\)/.exec(v);
    return m ? luminance(Number(m[1]), Number(m[2]), Number(m[3])) : null;
  };

  it("the ring colour reaches 3:1 against the page and the card in every theme block (WCAG 1.4.11)", () => {
    const blocks = css.split(/\n(?=[:.][a-z-]+(?:\s*\{|,))/).filter((b) => /--ring:/.test(b));
    expect(blocks.length).toBeGreaterThanOrEqual(4);
    for (const block of blocks) {
      const ring = parse(/--ring:\s*([^;]+);/.exec(block)![1]);
      for (const token of ["--background", "--card"]) {
        const surface = parse(new RegExp(`${token}:\s*([^;]+);`).exec(block)![1]);
        expect(ring, block.slice(0, 30)).not.toBeNull();
        expect(surface, `${token} in ${block.slice(0, 30)}`).not.toBeNull();
        expect(contrast(ring!, surface!), `${token} in ${block.slice(0, 30)}`).toBeGreaterThanOrEqual(3);
      }
    }
  });

  it("everything that does not draw its own ring gets a solid 2px ring-coloured outline, not the 50% one", () => {
    expect(css).toMatch(/:focus-visible\s*\{\s*outline:\s*2px solid var\(--ring\);\s*outline-offset:\s*2px;\s*\}/);
  });
});
