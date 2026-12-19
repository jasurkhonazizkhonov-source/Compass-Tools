import type { Metadata } from "next";
import { marketingMetadata } from "@/lib/marketing/seo";
import { PRODUCT_NAME } from "@/lib/company-config";
import { LegalDocument, LegalSection } from "@/components/marketing/legal-layout";

export const metadata: Metadata = marketingMetadata({
  title: `Terms of Service — ${PRODUCT_NAME}`,
  description: `The terms for using this website and the ${PRODUCT_NAME} CRM: acceptable use, customer-data responsibility, third-party integrations and liability.`,
  path: "/terms",
});

export default function TermsPage() {
  return (
    <LegalDocument
      trail={[{ label: "Home", href: "/" }, { label: "Terms of Service" }]}
      title="Terms of Service"
      updated={`Last updated: ${new Date().toLocaleDateString("en-US", { year: "numeric", month: "long" })}`}
    >
      <LegalSection title="Use of this website">
              <p>
                This website describes {PRODUCT_NAME}, a CRM platform for travel agencies. It is provided for general
                informational purposes. You agree to use it lawfully and not to submit false, misleading, or abusive
                content through the Contact form or any other form on this site.
              </p>
            </LegalSection>
            <LegalSection title="Contact form submissions">
              <p>
                Submitting the Contact form does not create any booking, purchase, or binding agreement — it is a
                request for our team to get back to you about {PRODUCT_NAME}. It is not a channel for a travel
                agency&apos;s own customers to make or change a travel booking; a traveler with a booking question should
                use the specific travel agency&apos;s own website or contact information.
              </p>
            </LegalSection>
            <LegalSection title="Use of the CRM application">
              <p>
                Access to the {PRODUCT_NAME} application (Client Login) is restricted to authorized staff of the travel
                agencies that use it. An account holder is responsible for keeping their account secure and for the
                accuracy of the information they enter into the system. Attempting to access the application without
                authorization, or to use it to store or process information you are not authorized to handle, is
                prohibited.
              </p>
            </LegalSection>
            <LegalSection title="Acceptable use">
              <p>
                You agree not to use {PRODUCT_NAME} or this website to violate any law, to attempt to bypass its security
                controls, to interfere with its normal operation, or to collect, store, or transmit payment card data
                outside of the application&apos;s own built-in card-handling feature.
              </p>
            </LegalSection>
            <LegalSection title="Customer data responsibility">
              <p>
                Where a travel agency enters its own customers&apos; information into {PRODUCT_NAME}, that agency is
                responsible for having the right to collect and use that information, and for its own communications
                with its customers. {PRODUCT_NAME} stores and processes that information on the agency&apos;s behalf, as
                described in our{" "}
                <a href="/privacy">
                  Privacy Policy
                </a>
                .
              </p>
            </LegalSection>
            <LegalSection title="Third-party integrations">
              <p>
                {PRODUCT_NAME} integrates with Google Sign-In and, where a user chooses to connect it, the Gmail API to
                send email on that user&apos;s behalf. Use of those integrations is also subject to Google&apos;s own
                terms. We are not responsible for the availability of these third-party services.
              </p>
            </LegalSection>
            <LegalSection title="Service availability">
              <p>
                We aim to keep {PRODUCT_NAME} available and reliable, but do not guarantee uninterrupted access.
                Maintenance, third-party outages (including our hosting, database, or email providers), or unforeseen
                issues may occasionally affect availability.
              </p>
            </LegalSection>
            <LegalSection title="Disclaimers and limitation of liability">
              <p>
                {PRODUCT_NAME} is provided on an &quot;as is&quot; basis without warranties of any kind, express or implied. To the
                fullest extent permitted by law, {PRODUCT_NAME} is not liable for indirect, incidental, or consequential
                damages arising from use of this website or the application.
              </p>
            </LegalSection>
            <LegalSection title="Changes to these terms">
              <p>We may update these terms from time to time. The date above reflects the most recent revision.</p>
            </LegalSection>
            <LegalSection title="Contact">
              <p>
                Questions about these terms can be sent through our{" "}
                <a href="/contact">
                  Contact
                </a>{" "}
                page.
              </p>
            </LegalSection>
    </LegalDocument>
  );
}
