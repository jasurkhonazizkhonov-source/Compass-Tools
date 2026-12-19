import type { Metadata } from "next";
import { marketingMetadata, pageJsonLd } from "@/lib/marketing/seo";
import { JsonLd } from "@/components/marketing/json-ld";
import { LayoutDashboard, Clock, ShieldCheck } from "lucide-react";
import { PRODUCT_NAME } from "@/lib/company-config";
import { ContactForm } from "@/components/marketing/contact-form";
import { Container, PageHero, Section } from "@/components/marketing/public-ui";

// This page is Compass Tools' OWN public contact form (posts to
// /api/public/crm-inquiry, shown only in the Admin "CRM Inquiries" inbox —
// see src/server/public-inquiry.ts). It is for questions about the CRM
// product itself (demos, features, support, billing) — never for Business
// Flights Travel's travel-customer inquiries, which are a completely
// separate website and system (businessflights.travel →
// /api/public/contact-inquiry → the "Get In Touch" inbox). Copy here must
// read as "contact Compass Tools", not "contact a travel agency".
const CONTACT_DESCRIPTION =
  "Questions about Compass Tools — a demo, a feature, technical support, or billing? Send us a message and our team will get back to you.";

export const metadata: Metadata = marketingMetadata({ title: `Contact Us — ${PRODUCT_NAME}`, description: CONTACT_DESCRIPTION, path: "/contact" });

const REASSURANCES = [
  { icon: LayoutDashboard, title: "A real person reviews it", body: `Your message is reviewed by a member of the ${PRODUCT_NAME} team, not an automated reply.` },
  { icon: Clock, title: "Prompt response", body: "We aim to get back to you through the phone number or email address you provide." },
  { icon: ShieldCheck, title: "Sent securely", body: "Your message is submitted over HTTPS. Never include card numbers or other sensitive financial details." },
];

export default function ContactPage() {
  return (
    <>
      <JsonLd data={pageJsonLd("ContactPage", { name: `Contact ${PRODUCT_NAME}`, description: CONTACT_DESCRIPTION, path: "/contact" })} />
      <PageHero
        trail={[{ label: "Home", href: "/" }, { label: "Contact" }]}
        title={`Contact ${PRODUCT_NAME}`}
        lede="Have a question about a demo, a feature, your account, or billing? Send us a message below and our team will get back to you."
      />
      <Section tone="paper" className="py-12 sm:py-20">
        <Container className="grid items-start gap-10 lg:grid-cols-[0.8fr_1.2fr] lg:gap-14">
          <ul className="space-y-4">
            {REASSURANCES.map(({ icon: Icon, title, body }) => (
              <li key={title} className="flex gap-4 rounded-md border border-l-4 border-pub-line border-l-pub-teal bg-pub-surface p-5">
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-sm bg-pub-ink">
                  <Icon className="h-5 w-5 text-pub-teal" aria-hidden />
                </span>
                <div>
                  <h2 className="font-display text-lg font-semibold text-pub-text">{title}</h2>
                  <p className="mt-1 text-sm leading-relaxed text-pub-muted">{body}</p>
                </div>
              </li>
            ))}
          </ul>
          <div className="rounded-md border border-t-[3px] border-pub-line border-t-pub-teal bg-pub-surface shadow-pub-card">
            <ContactForm />
          </div>
        </Container>
      </Section>
    </>
  );
}
