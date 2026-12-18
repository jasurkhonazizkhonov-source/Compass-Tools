import { describe, it, expect } from "vitest";
import { describeSubscribeOutcome, marketableSubscriberWhere, excludesUnverifiedSubscribers, SUBSCRIBE_BULK_LABEL, SUBSCRIBE_IMPORT_LABEL, SUBSCRIBE_LEAD_LABEL, SUBSCRIBE_CHECKBOX_DEFAULT_CHECKED } from "../subscriber-opt-in";

describe("subscriber opt-in wording", () => {
  it("the tick box is the staff member's statement that the person agreed, and starts UNticked", () => {
    expect(SUBSCRIBE_CHECKBOX_DEFAULT_CHECKED).toBe(false);
    expect(SUBSCRIBE_BULK_LABEL).toBe("These customers have agreed to receive marketing emails: add their email addresses to the subscribers list");
    expect(SUBSCRIBE_LEAD_LABEL).toBe("This customer has agreed to receive marketing emails: add this email address to the subscribers list");
    expect(SUBSCRIBE_IMPORT_LABEL).toBe("These people have agreed to receive marketing emails from us");
    for (const label of [SUBSCRIBE_BULK_LABEL, SUBSCRIBE_LEAD_LABEL, SUBSCRIBE_IMPORT_LABEL]) expect(label.length).toBeLessThanOrEqual(500); // stored whole, as evidence
  });

  it("marketing e-mail goes only to active subscribers with a recorded basis; an address a staff member only typed never qualifies", () => {
    const safe = { companyId: "co", status: "SUBSCRIBED", consentBasis: { in: ["CUSTOMER_OPT_IN", "STAFF_ATTESTED"] } };
    // The SAFE default: records whose origin was never recorded are not sent to unless the business explicitly says so.
    expect(marketableSubscriberWhere("co", {})).toEqual(safe);
    expect(marketableSubscriberWhere("co", { MARKETING_EXCLUDE_UNVERIFIED_SUBSCRIBERS: "true" })).toEqual(safe);
    for (const odd of ["", "  ", "no", "0", "FALSE1", "off"]) expect(marketableSubscriberWhere("co", { MARKETING_EXCLUDE_UNVERIFIED_SUBSCRIBERS: odd }), odd).toEqual(safe); // a typo never opens the list
    expect(marketableSubscriberWhere("co", { MARKETING_EXCLUDE_UNVERIFIED_SUBSCRIBERS: " False " })).toEqual({ companyId: "co", status: "SUBSCRIBED", consentBasis: { in: ["CUSTOMER_OPT_IN", "STAFF_ATTESTED", "LEGACY_UNVERIFIED"] } });
    expect(excludesUnverifiedSubscribers({})).toBe(true);
    expect(excludesUnverifiedSubscribers({ MARKETING_EXCLUDE_UNVERIFIED_SUBSCRIBERS: "false" })).toBe(false);
    for (const env of [{}, { MARKETING_EXCLUDE_UNVERIFIED_SUBSCRIBERS: "true" }, { MARKETING_EXCLUDE_UNVERIFIED_SUBSCRIBERS: "false" }, { MARKETING_EXCLUDE_UNVERIFIED_SUBSCRIBERS: "1" }]) {
      expect(JSON.stringify(marketableSubscriberWhere("co", env))).not.toContain("STAFF_ENTERED");
    }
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
