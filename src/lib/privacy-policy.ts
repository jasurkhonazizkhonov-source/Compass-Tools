// The customer-facing Privacy Policy a company links from its e-mails. The policy belongs to one company: it is chosen from that company's own record, never assumed, so another company's
// e-mail can never carry somebody else's policy. Today only Business Flights Travel publishes one (the owner's address, 21 Dec 2026); a company without an entry gets no sentence at all.

const BUSINESS_FLIGHTS_TRAVEL_POLICY = "https://www.businessflights.travel/privacy-policy";

function hostOf(website: string | null | undefined): string | null {
  if (!website?.trim()) return null;
  try {
    const url = new URL(/^https?:\/\//i.test(website.trim()) ? website.trim() : `https://${website.trim()}`);
    return url.hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return null;
  }
}

export function companyPrivacyPolicyUrl(company: { name?: string | null; website?: string | null }): string | null {
  if (hostOf(company.website) === "businessflights.travel") return BUSINESS_FLIGHTS_TRAVEL_POLICY;
  // A company record that has not had its website filled in yet is still recognised by its name.
  if (!hostOf(company.website) && company.name?.trim().toLowerCase() === "business flights travel") return BUSINESS_FLIGHTS_TRAVEL_POLICY;
  return null;
}

// The other facts of the company footer that marketing e-mails carry (21-24 Dec 2026). Same rule as above: chosen from the company's own record, never assumed. The Terms page
// and the street address were read from the website itself (its `/terms-of-service` page answers 200, `COMPANY_ADDRESS` in its constants); nothing here is guessed.
const BUSINESS_FLIGHTS_TRAVEL_TERMS = "https://www.businessflights.travel/terms-of-service";
const BUSINESS_FLIGHTS_TRAVEL_ADDRESS = "350 Sansome St, San Francisco, CA 94104, United States";

function isBusinessFlightsTravel(company: { name?: string | null; website?: string | null }): boolean {
  return companyPrivacyPolicyUrl(company) !== null;
}

/** The company's Terms page (shown as "Terms of Use"), or null when its record has no known one. */
export function companyTermsUrl(company: { name?: string | null; website?: string | null }): string | null {
  return isBusinessFlightsTravel(company) ? BUSINESS_FLIGHTS_TRAVEL_TERMS : null;
}

/** The company's postal address for the footer, or null when its record has no known one. */
export function companyAddress(company: { name?: string | null; website?: string | null }): string | null {
  return isBusinessFlightsTravel(company) ? BUSINESS_FLIGHTS_TRAVEL_ADDRESS : null;
}
