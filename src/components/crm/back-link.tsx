import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * The "Back to …" control at the top of a detail page. A framed button whose visible border IS its clickable area.
 *
 * Why the wrapper: the previous links were `display:flex`, i.e. block level, so each one stretched across the whole row and a click far to the right of the words still
 * navigated. The link here is as wide as its content (`w-fit`, inside a row that does not stretch it), has no pseudo-element or negative margin that would reach past the frame,
 * and keeps the button system's hover, keyboard focus ring and pressed states. On a phone it is at least 40px tall, and the frame grows with it.
 */
export function BackLink({ href, children, className }: { href: string; children: React.ReactNode; className?: string }) {
  return (
    <div className={cn("flex", className)}>
      <Link href={href} data-testid="back-link" className={cn(buttonVariants({ variant: "outline", size: "sm" }), "w-fit gap-1.5 text-muted-foreground hover:text-foreground max-md:min-h-10 max-md:px-3")}>
        <ArrowLeft className="h-3.5 w-3.5" aria-hidden />
        {children}
      </Link>
    </div>
  );
}
