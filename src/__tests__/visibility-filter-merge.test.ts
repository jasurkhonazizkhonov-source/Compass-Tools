// @vitest-environment node
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import ts from "typescript";

// A row-visibility filter (server/visibility.ts) is an ordinary object: { OR: [...] } for a manager's team or an agent's quotes, { id: "..." } when nobody is signed
// in. Spreading it into a query object next to a key of the same name replaces that part of it WITHOUT an error, and the query then reads far more than the viewer
// may see (found 2026-11-28 in the referrer search). So: no `OR` beside a spread visibility filter, and no `id` or `contact` written after it. Combine with
// `AND: [filter, condition]` instead. A place that is genuinely safe is listed below with the reason.

const SRC = path.resolve(__dirname, "..");
const FILTER = /(VisibilityWhere|AccessForQuoting|visibleAttachmentWhere)$/;

/** "file:key" -> why the later key cannot widen what is read. */
const REVIEWED: Record<string, string> = {
  "app/api/attachments/[id]/file/route.ts:id": "the requested file; reached only with a signed-in actor, whose attachment filter never uses `id`",
  "server/actions/booking-cvv.ts:contact": "repeats the viewer's own company, which every filter's `contact` condition already requires; the team and ownership rule is in `OR`",
  "server/queries/booking-cvv.ts:contact": "repeats the viewer's own company, which every filter's `contact` condition already requires; the team and ownership rule is in `OR`",
  "server/actions/sequence-enroll-contacts.ts:id": "paging cursor; reached only with a signed-in actor, whose contact filter never uses `id`",
};

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return /^(__tests__|__integration__|generated)$/.test(entry.name) ? [] : sourceFiles(full);
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [full] : [];
  });
}

/** Keys an element of an object literal can contribute, looking through `...(condition ? { a } : {})`. */
function keysOf(node: ts.Node): string[] {
  if (ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) return [node.name.getText()];
  const keys: string[] = [];
  const visit = (inner: ts.Node) => {
    if (ts.isObjectLiteralExpression(inner)) inner.properties.forEach((p) => keys.push(...keysOf(p)));
    else if (ts.isParenthesizedExpression(inner)) visit(inner.expression);
    else if (ts.isConditionalExpression(inner)) [inner.whenTrue, inner.whenFalse].forEach(visit);
    else if (ts.isBinaryExpression(inner)) visit(inner.right);
  };
  if (ts.isSpreadAssignment(node)) visit(node.expression);
  return keys;
}

export function overwrites(file: string, text: string): string[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  // Names bound to a filter: const visible = contactVisibilityWhere(actor)
  const bound = new Set<string>();
  const isFilterCall = (n: ts.Node) => ts.isCallExpression(n) && FILTER.test(n.expression.getText());
  const collect = (node: ts.Node) => {
    if (ts.isVariableDeclaration(node) && node.initializer && isFilterCall(node.initializer)) bound.add(node.name.getText());
    ts.forEachChild(node, collect);
  };
  collect(source);

  const found: string[] = [];
  const walk = (node: ts.Node) => {
    if (ts.isObjectLiteralExpression(node)) {
      const at = node.properties.findIndex((p) => ts.isSpreadAssignment(p) && (isFilterCall(p.expression) || bound.has(p.expression.getText())));
      if (at >= 0) {
        node.properties.forEach((property, index) => {
          if (index === at) return;
          for (const key of keysOf(property)) if (key === "OR" || (index > at && (key === "id" || key === "contact"))) found.push(`${file}:${key}`);
        });
      }
    }
    ts.forEachChild(node, walk);
  };
  walk(source);
  return found;
}

describe("a visibility filter is never overwritten by a sibling key", () => {
  it("the check recognises the shapes it exists to stop", () => {
    expect(overwrites("a.ts", "const w = { ...contactVisibilityWhere(v), ...(x ? { id: { not: x } } : {}) };")).toEqual(["a.ts:id"]);
    expect(overwrites("a.ts", "const w = { OR: terms, ...leadVisibilityWhere(v) };")).toEqual(["a.ts:OR"]);
    expect(overwrites("a.ts", "const f = quoteVisibilityWhere(v); q({ where: { ...f, contact: c } });")).toEqual(["a.ts:contact"]);
    expect(overwrites("a.ts", "const w = { id: leadId, ...leadVisibilityWhere(v), status: 'NEW' };")).toEqual([]);
    expect(overwrites("a.ts", "const w = { AND: [contactVisibilityWhere(v), { OR: terms }] };")).toEqual([]);
  });

  it("no query in the application does it, outside the reviewed places", () => {
    const found = sourceFiles(SRC).flatMap((file) => overwrites(path.relative(SRC, file).replace(/\\/g, "/"), readFileSync(file, "utf8")));
    expect([...new Set(found)].sort()).toEqual(Object.keys(REVIEWED).sort());
  });
});
