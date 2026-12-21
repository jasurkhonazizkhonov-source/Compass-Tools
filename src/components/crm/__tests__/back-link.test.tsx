// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { BackLink } from "../back-link";

// The "Back to …" controls used to be block-level links (display:flex): the whole row to the right of the words was clickable. The geometry itself (click just outside the frame
// does nothing) is checked in a real browser by scripts in the audit notes; here we pin the structure that guarantees it and make sure no page goes back to a hand-rolled link.

describe("BackLink", () => {
  it("is a link to the given page with a frame, sized to its content, with the button system's focus and pressed states", () => {
    render(<BackLink href="/leads">Back to Leads</BackLink>);
    const link = screen.getByRole("link", { name: "Back to Leads" });
    expect(link.getAttribute("href")).toBe("/leads");
    const classes = link.className.split(/\s+/);
    expect(classes).toContain("w-fit");
    expect(classes).toContain("inline-flex"); // never block-level `flex`
    expect(classes).not.toContain("flex");
    expect(classes).toContain("border-border"); // a visible frame (outline variant)
    expect(link.className).toMatch(/focus-visible:/);
    expect(link.className).toMatch(/max-md:min-h-10/); // 40px touch target on phones, frame included
    expect(link.className).not.toMatch(/after:absolute|before:absolute|-inset|stretched/);
    // the icon is decoration: the accessible name is the words only
    expect(link.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
  });

  it("every 'Back to …' link in the app is a BackLink (no hand-written one can be block-level again)", () => {
    const SRC = path.resolve(__dirname, "..", "..", "..");
    const walk = (dir: string): string[] =>
      readdirSync(dir).flatMap((n) => {
        const f = path.join(dir, n);
        return statSync(f).isDirectory() ? (/__tests__|__integration__|generated/.test(f) ? [] : walk(f)) : f.endsWith(".tsx") ? [f] : [];
      });
    const offenders = walk(SRC)
      .filter((f) => !f.includes(`${path.sep}(marketing)${path.sep}`) && !f.endsWith("back-link.tsx"))
      .filter((f) => /<Link\b[^>]*>\s*(?:<ArrowLeft[^>]*\/>\s*)?Back to /.test(readFileSync(f, "utf-8")) && !/asChild/.test(readFileSync(f, "utf-8")))
      .map((f) => path.relative(SRC, f));
    expect(offenders).toEqual([]);
  });
});
