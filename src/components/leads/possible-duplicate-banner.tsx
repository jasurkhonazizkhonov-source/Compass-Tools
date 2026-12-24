import Link from "next/link";
import { CopyCheck } from "lucide-react";
import { formatCrmDateTime } from "@/lib/relative-time";

type Who = { id: string; createdAt: Date; contact: { firstName: string; lastName: string } };
const when = (d: Date) => formatCrmDateTime(d);

/**
 * Shown at the top of a lead that is marked as a possible duplicate of an earlier request (or has had possible duplicates marked against it). Plain, read-only information: the
 * two records stay independent, nothing was merged or changed on the original, and a link is shown only for a lead the viewer may open.
 */
export function PossibleDuplicateBanner({ original, originalNotVisible, repeats }: { original: Who | null; originalNotVisible: boolean; repeats: Who[] }) {
  if (!original && !originalNotVisible && repeats.length === 0) return null;
  return (
    <div role="note" className="flex items-start gap-3 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950" data-testid="possible-duplicate-banner">
      <CopyCheck className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
      <div className="min-w-0 space-y-1">
        {(original || originalNotVisible) && (
          <p>
            <strong className="font-semibold">Possible duplicate.</strong> This request has the same trip and customer details as an earlier request received less than 30 minutes before it.{" "}
            {original ? (
              <>
                The original is{" "}
                <Link href={`/leads/${original.id}`} className="font-medium underline underline-offset-2">
                  {original.contact.firstName} {original.contact.lastName}, received {when(original.createdAt)}
                </Link>
                . It follows that lead and is not handed out separately.
              </>
            ) : (
              <>The original lead belongs to someone else.</>
            )}
          </p>
        )}
        {repeats.length > 0 && (
          <p>
            <strong className="font-semibold">{repeats.length === 1 ? "A possible duplicate was" : `${repeats.length} possible duplicates were`} received for this lead:</strong>{" "}
            {repeats.map((r, i) => (
              <span key={r.id}>
                {i > 0 && ", "}
                <Link href={`/leads/${r.id}`} className="font-medium underline underline-offset-2">
                  {when(r.createdAt)}
                </Link>
              </span>
            ))}
            . Each is its own lead; none changed this one.
          </p>
        )}
      </div>
    </div>
  );
}
