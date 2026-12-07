// Run-time checks for the arguments of Server Actions. Every export of a "use server" file is a network endpoint: its TypeScript types are erased, so a direct caller
// can send any value React can serialise. An object such as { not: "" } where an id belongs is a database FILTER, not an id: a visibility check written as
// findFirst({ where: { id, ...visibility } }) then matches any record the caller may see, and the statement after it (findMany, updateMany, deleteMany) applies the
// same filter to everybody's records. So an action checks the type of each argument before the value reaches a query (found 2026-11-28; the guard test is
// server-action-argument-guard.test.ts, which fails when a new action forgets).
//
// A refusal is deliberately generic: only a caller that bypasses the interface can ever see it.

/** Longest id the application produces is far below this (cuid, UUID, 32-character tokens). */
const MAX_ID_LENGTH = 200;

export class InvalidActionArgument extends Error {
  constructor() {
    super("Invalid request");
    this.name = "InvalidActionArgument";
  }
}

const isId = (value: unknown): boolean => typeof value === "string" && value.length <= MAX_ID_LENGTH;
const isMissing = (value: unknown): boolean => value === undefined || value === null;

/** Each value must be an id: a short plain string. */
export function requireIdArgs(...values: unknown[]): void {
  if (!values.every(isId)) throw new InvalidActionArgument();
}

/** Each value must be an id, or absent. */
export function optionalIdArgs(...values: unknown[]): void {
  if (!values.every((v) => isMissing(v) || isId(v))) throw new InvalidActionArgument();
}

/** The value must be a list of ids. How many are allowed stays the action's own rule. */
export function requireIdListArgs(values: unknown): void {
  if (!Array.isArray(values) || !values.every(isId)) throw new InvalidActionArgument();
}

/** Each value must be a plain string of any length (the action's own schema limits the length). */
export function requireTextArgs(...values: unknown[]): void {
  if (!values.every((v) => typeof v === "string")) throw new InvalidActionArgument();
}

/** The value must be a list of plain strings. */
export function requireTextListArgs(values: unknown): void {
  if (!Array.isArray(values) || !values.every((v) => typeof v === "string")) throw new InvalidActionArgument();
}

/** Each value must be a plain string, or absent. */
export function optionalTextArgs(...values: unknown[]): void {
  if (!values.every((v) => isMissing(v) || typeof v === "string")) throw new InvalidActionArgument();
}
