import type { Metadata } from "next";

export const metadata: Metadata = { title: "Link not available" };

// One answer for every link that does not open a quote - unknown, expired, replaced or mistyped - so nothing about any record can be learned from it.
export default function QuoteLinkUnavailable() {
  return (
    <main className="min-h-screen bg-muted/30 flex items-center justify-center px-4 py-16">
      <div className="max-w-md rounded-xl border bg-background p-8 text-center space-y-3">
        <h1 className="text-xl font-semibold tracking-tight text-foreground">This Link Is Not Available</h1>
        <p className="text-sm text-muted-foreground">
          It may have expired or been replaced, or the address may be incomplete. Please ask your travel agent to send you a current link.
        </p>
      </div>
    </main>
  );
}
