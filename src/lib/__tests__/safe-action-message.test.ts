import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { safeActionMessage } from "@/lib/safe-action-message";

// What production sends to the browser instead of the message of an error thrown inside a Server Action.
const MASKED =
  "An error occurred in the Server Components render. The specific message is omitted in production builds to avoid leaking sensitive details. A digest property is included on this error instance which may provide additional details about the nature of the error.";

describe("safeActionMessage", () => {
  it("replaces the masked production text with the screen's own sentence", () => {
    expect(safeActionMessage(new Error(MASKED), "Failed to save changes")).toBe("Failed to save changes");
  });

  it("keeps a readable message, and falls back for an empty one or a value that is not an Error", () => {
    expect(safeActionMessage(new Error("Add at least one passenger"), "Failed")).toBe("Add at least one passenger");
    expect(safeActionMessage(new Error(""), "Failed")).toBe("Failed");
    expect(safeActionMessage("boom", "Failed")).toBe("Failed");
  });
});

describe("screens never show a thrown message without that check", () => {
  const sources: string[] = [];
  (function walk(dir: string) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== "__tests__") walk(full);
      } else if (full.endsWith(".tsx")) sources.push(full);
    }
  })(path.resolve(__dirname, "../.."));

  it("no `x instanceof Error ? x.message : …` anywhere in a screen", () => {
    expect(sources.length).toBeGreaterThan(100);
    const offenders = sources.filter((file) => /\b(\w+) instanceof Error \? \1\.message :/.test(readFileSync(file, "utf8")));
    expect(offenders.map((file) => path.basename(file))).toEqual([]);
  });
});
