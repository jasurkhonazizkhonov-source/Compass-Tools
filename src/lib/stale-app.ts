"use client";

import { toast } from "sonner";

// A tab that was opened before a deployment still runs the previous build's JavaScript. Every build gets new Server Action ids (the id is salted with a
// per-build key), so the server answers such a tab with "action not found" for EVERY action, and nothing in that tab can recover without a reload.
// Background pollers must therefore stop at the first such answer instead of retrying for as long as the tab stays open (which filled the server log with
// "Failed to find Server Action" and left the person without lead offers or notifications, with no sign of why). See docs/DEPLOYMENT.md.

export const APP_UPDATED_TOAST_ID = "app-updated";

let stale = false;

/** True for the error Next.js throws in the browser when the server does not know the Server Action a tab called (checked by name: the class sets it). */
export function isStaleDeploymentError(error: unknown): boolean {
  return error instanceof Error && error.name === "UnrecognizedActionError";
}

/** Whether this tab has already learnt that it runs an older build than the server. */
export function isAppStale(): boolean {
  return stale;
}

/** Tells the person, once, that this tab must be reloaded. It never reloads by itself: the page may hold unsaved input. */
export function showAppUpdatedNotice(): void {
  toast.warning("Compass Tools has been updated", {
    id: APP_UPDATED_TOAST_ID,
    description: "Reload this tab to keep receiving lead offers and notifications. Copy anything you have not saved first.",
    duration: Number.POSITIVE_INFINITY,
    action: { label: "Reload", onClick: () => window.location.reload() },
  });
}

export function markAppStale(): void {
  stale = true;
  showAppUpdatedNotice();
}

/** Test seam: a real tab only leaves the stale state by reloading. */
export function resetStaleAppForTests(): void {
  stale = false;
}
