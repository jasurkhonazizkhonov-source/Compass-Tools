// The layout every manual email composer uses, so a long message can never push Cancel and Send off the screen.
//
//   dialog            never taller than the visible window (dvh follows a mobile browser's toolbars), laid out as a column
//   title / buttons   keep their own height, so they are always visible
//   fields            the part in between. The message box gives way first: it grows with the text until the dialog is full and then scrolls on its own. Only in a
//                     window too short even for the smallest message box (a phone held sideways) does this middle part scroll as a whole, with the buttons still in view.

/** Add to DialogContent. */
export const COMPOSER_DIALOG = "flex max-h-[calc(100dvh-2rem)] flex-col sm:max-w-lg";
/** The container of the fields. The negative margin and padding leave room for the focus rings, which a scrolling box would otherwise clip. */
export const COMPOSER_FIELDS = "-m-1 flex min-h-0 flex-col gap-3 overflow-y-auto p-1 [@media(max-height:600px)]:gap-2";
/** A field that keeps its height (recipient, subject). */
export const COMPOSER_FIXED_FIELD = "shrink-0 space-y-1.5";
/** The message field: label plus text box, the only part that grows and shrinks. */
export const COMPOSER_MESSAGE_FIELD = "flex min-h-[7.75rem] flex-col gap-1.5";
/** Extra recipients and the context above the fields give up height first, in proportion to the window, and scroll within themselves. */
export const COMPOSER_RECIPIENTS = "max-h-[min(7rem,14dvh)] space-y-1 overflow-y-auto rounded-md border p-2";
export const COMPOSER_CONTEXT = "max-h-[min(10rem,14dvh)] shrink-0 overflow-y-auto [@media(max-height:600px)]:max-h-[10dvh]";
/** Add to DialogFooter: in a short window the two buttons sit side by side instead of stacked. */
export const COMPOSER_FOOTER = "[@media(max-height:600px)]:flex-row [@media(max-height:600px)]:justify-end";
/** Add to DialogTitle: a long name or address wraps instead of running under the close button or off a narrow screen. */
export const COMPOSER_TITLE = "pr-8 leading-snug [overflow-wrap:anywhere]";
/** The text box itself. */
export const COMPOSER_MESSAGE = "min-h-24 shrink overflow-y-auto";
