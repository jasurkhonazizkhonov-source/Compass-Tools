"use client";

import Link from "next/link";
import { Button } from "@/components/ui/button";
import { trackViewDealClicked } from "@/server/actions/booking";

/**
 * The customer's deliberate "View Deal" action, and the ONLY thing that marks a quote VIEWED.
 *
 * Opening, refreshing or previewing the quote page never does: an e-mail scanner or a link-preview service that fetches the page must not make a quote look viewed. Only a click
 * (or Enter on the focused link, or a middle click that opens it in a new tab) reaches the server. A script-running scanner that really clicks cannot be told from a person.
 *
 * The click is recorded without delaying or blocking the navigation: a failed request is ignored, and a repeated click is harmless because the server only ever moves
 * SENT or READ to VIEWED (see trackViewDealClicked).
 */
export function ViewDealButton({ token }: { token: string }) {
  const record = () => {
    void trackViewDealClicked(token).catch(() => undefined);
  };
  return (
    <Button asChild size="lg" className="w-full">
      <Link
        href={`/quote/${token}/book`}
        onClick={record}
        onAuxClick={(event) => {
          if (event.button === 1) record();
        }}
      >
        View Deal
      </Link>
    </Button>
  );
}
