import Link from "next/link";

/**
 * A customer's name in a list. With a lead the viewer may open it is a link to that lead (keyboard reachable, with a visible focus ring and a hover underline);
 * without one it is the same text as before, never a dead or invented link.
 */
export function CustomerLeadLink({ name, leadId }: { name: string; leadId: string | null | undefined }) {
  if (!leadId) return <>{name}</>;
  return (
    <Link
      href={`/leads/${leadId}`}
      className="rounded-sm hover:underline hover:text-primary focus-visible:underline focus-visible:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
    >
      {name}
    </Link>
  );
}
