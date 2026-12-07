// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import "@/test/rtl-setup";

// The dialog's labels were visible but not connected to their fields, so the fields had no name for a screen reader
// and clicking a label did nothing.

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/server/actions/leads", () => ({ createLead: vi.fn(), findDuplicateContact: vi.fn(), searchContactsForReferralAction: vi.fn(async () => []) }));
vi.mock("@/server/queries/reference-data", () => ({ searchAirports: vi.fn(async () => []) }));

import { NewLeadDialog } from "../new-lead-dialog";

afterEach(() => {
  cleanup();
});

describe("New Lead dialog labels", () => {
  it.each([/^First Name/, /^Last Name/, /^Phone \*/, /^Email/, /^Preferred Airline$/, /^Budget \(USD\)$/, /^Notes$/])(
    "connects the %s label to a text field",
    (label) => {
      render(<NewLeadDialog agents={[]} currentAccountId="account-1" />);
      fireEvent.click(screen.getByRole("button", { name: "New Lead" }));

      const field = screen.getByLabelText(label, { selector: "input, textarea" });
      expect(field.id).not.toBe("");
    },
  );
});
