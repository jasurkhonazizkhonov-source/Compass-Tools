import Link from "next/link";

/** "Possible duplicate" mark in the Leads list. Links to the original only when the viewer may open it. */
export function DuplicateMark({ originalId, openable }: { originalId: string | null; openable: Set<string> }) {
  if (!originalId) return null;
  const label = "Possible duplicate";
  return (
    <span className="mt-0.5 inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-medium text-amber-900" data-testid="possible-duplicate-mark">
      {openable.has(originalId) ? (
        <Link href={`/leads/${originalId}`} className="underline underline-offset-2" aria-label="Possible duplicate: open the original lead">
          {label}
        </Link>
      ) : (
        label
      )}
    </span>
  );
}
