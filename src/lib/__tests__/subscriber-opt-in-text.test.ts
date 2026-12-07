import { describe, it, expect } from "vitest";
import { describeSubscribeOutcome, SUBSCRIBE_BULK_LABEL, SUBSCRIBE_LEAD_LABEL, SUBSCRIBE_CHECKBOX_DEFAULT_CHECKED } from "../subscriber-opt-in";

describe("subscriber opt-in wording", () => {
  it("uses the labels the business asked for and starts ticked", () => {
    expect(SUBSCRIBE_BULK_LABEL).toBe("Add these email addresses to the subscribers list");
    expect(SUBSCRIBE_LEAD_LABEL).toBe("Add this email address to the subscribers list");
    expect(SUBSCRIBE_CHECKBOX_DEFAULT_CHECKED).toBe(true);
  });

  it("says nothing when nothing was offered", () => {
    expect(describeSubscribeOutcome(null)).toBeNull();
    expect(describeSubscribeOutcome(undefined)).toBeNull();
  });

  it("reports only counts, including addresses that were not re-subscribed", () => {
    const text = describeSubscribeOutcome({ added: 3, alreadySubscribed: 1, optedOut: 2, skipped: 1 });
    expect(text).toBe("3 added to the subscribers list; 1 already subscribed; 2 not added because those addresses unsubscribed or are suppressed; 1 skipped.");
    expect(describeSubscribeOutcome({ added: 0, alreadySubscribed: 0, optedOut: 1, skipped: 0 })).toMatch(/that address unsubscribed or is suppressed/);
  });

  it("an all-zero outcome is not reported as a success", () => {
    expect(describeSubscribeOutcome({ added: 0, alreadySubscribed: 0, optedOut: 0, skipped: 0 })).toBe("No e-mail address was available to add.");
  });
});
