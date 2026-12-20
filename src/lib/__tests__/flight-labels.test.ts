import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { CabinClass, TripType } from "@/generated/prisma/enums";
import { CABIN_CLASS_LABELS, TRIP_TYPE_LABELS, cabinClassLabel, tripTypeLabel } from "../flight-labels";

// The Leads list shows a lead's trip type and cabin class from these labels. They must cover every value the database can hold, and must read exactly as the forms that
// collect them do (the same wording in the table and in the dialog the agent fills in).
const SRC = path.resolve(__dirname, "..", "..");
const read = (...p: string[]) => readFileSync(path.join(SRC, ...p), "utf-8");

describe("flight labels", () => {
  it("cover every trip type and every cabin class the database defines, and nothing else", () => {
    expect(Object.keys(TRIP_TYPE_LABELS).sort()).toEqual(Object.values(TripType).sort());
    expect(Object.keys(CABIN_CLASS_LABELS).sort()).toEqual(Object.values(CabinClass).sort());
  });

  it("use the wording the brief and the forms use", () => {
    expect(TRIP_TYPE_LABELS).toEqual({ ONE_WAY: "One Way", ROUND_TRIP: "Round Trip", MULTI_CITY: "Multi City" });
    expect(CABIN_CLASS_LABELS).toEqual({ ECONOMY: "Economy", PREMIUM_ECONOMY: "Premium Economy", BUSINESS: "Business", FIRST: "First" });
  });

  it("show an unknown or missing stored value honestly instead of inventing one", () => {
    expect(tripTypeLabel(null)).toBe("—");
    expect(tripTypeLabel(undefined)).toBe("—");
    expect(tripTypeLabel("SOMETHING_NEW")).toBe("SOMETHING_NEW");
    expect(cabinClassLabel("")).toBe("—");
    expect(cabinClassLabel("SOMETHING_NEW")).toBe("SOMETHING_NEW");
  });

  it("agree with every form option list that offers these values", () => {
    const files = [
      ["components", "leads", "new-lead-dialog.tsx"],
      ["components", "leads", "travel-request-card.tsx"],
      ["components", "quotes", "quote-builder.tsx"],
      ["components", "quotes", "exchange-builder.tsx"],
      ["components", "quotes", "flight-segment-editor.tsx"],
    ];
    let checked = 0;
    for (const file of files) {
      const text = read(...file);
      for (const m of text.matchAll(/\{ value: "(ONE_WAY|ROUND_TRIP|MULTI_CITY)", label: "([^"]+)" \}/g)) {
        expect(m[2], `${file.join("/")} ${m[1]}`).toBe(TRIP_TYPE_LABELS[m[1] as TripType]);
        checked++;
      }
      for (const m of text.matchAll(/\{ value: "(ECONOMY|PREMIUM_ECONOMY|BUSINESS|FIRST)", label: "([^"]+)" \}/g)) {
        expect(m[2], `${file.join("/")} ${m[1]}`).toBe(CABIN_CLASS_LABELS[m[1] as CabinClass]);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(10);
  });

  it("the Leads list shows both columns, in the table and on the phone card", () => {
    const page = read("app", "(crm)", "leads", "page.tsx");
    expect(page).toContain("<TableHead>Trip type</TableHead>");
    expect(page).toContain("<TableHead>Cabin class</TableHead>");
    expect((page.match(/tripTypeLabel\(lead\.tripType\)/g) ?? []).length).toBe(2);
    expect((page.match(/cabinClassLabel\(lead\.cabinClass\)/g) ?? []).length).toBe(2);
  });
});
