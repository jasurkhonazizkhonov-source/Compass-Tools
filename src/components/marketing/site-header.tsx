import { PRODUCT_NAME } from "@/lib/company-config";
import { MARKETING_FEATURES } from "@/lib/marketing/features-data";
import { SiteHeaderClient } from "@/components/marketing/site-header-client";

// Public marketing site header — completely separate from the authenticated CRM's own sidebar/topbar (src/components/layout/sidebar.tsx,
// topbar.tsx), which stay untouched. This never renders on an authenticated CRM route. A server component: it resolves the Features menu
// data here so the client component receives only seven short labels instead of the whole features dataset.
export function SiteHeader() {
  const features = MARKETING_FEATURES.map((f) => ({ href: `/features/${f.slug}`, label: f.navLabel, summary: f.summary }));
  return <SiteHeaderClient productName={PRODUCT_NAME} features={features} />;
}
