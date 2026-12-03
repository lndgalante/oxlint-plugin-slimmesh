// Parses oxlint-disable and eslint-disable comments so suppressed model references are never
// included in flagged.json or overwritten by --flagged.
import { NO_INLINE_CONFIG } from "./linter.js";
import { RULE } from "./options.js";

const ESLINT_DIRECTIVE = /^\s*eslint-(disable-next-line|disable-line|disable|enable)\b(.*)$/s;
const ANY_DIRECTIVE = /^\s*(?:oxlint|eslint)-(disable-next-line|disable-line|disable|enable)\b(.*)$/s;

/** Returns a predicate `disabled(pos)` telling whether inline comments suppress this rule at `pos`. */
export function disabledAt(source, id, ignores = NO_INLINE_CONFIG) {
  if (ignores) return () => false;
  const names = [id, RULE];
  const lines = new Set();
  const blocks = [];
  let open = null;
  for (const { kind, rules, comment } of directives(source)) {
    if (rules.length && !rules.some((rule) => names.includes(rule))) continue;
    if (kind === "disable-next-line") lines.add(comment.loc.end.line + 1);
    else if (kind === "disable-line") lines.add(comment.loc.start.line);
    else if (kind === "disable") open ??= comment.loc.start;
    else if (open !== null) {
      blocks.push([open, comment.loc.start]);
      open = null;
    }
  }
  if (open !== null) blocks.push([open, null]);
  const compare = (a, b) => a.line - b.line || a.column - b.column;
  return (at) => lines.has(at.line) || blocks.some(([from, to]) => compare(from, at) <= 0 && (!to || compare(at, to) < 0));
}

/** Extracts inline disable/enable directive comments from `source`. */
export function directives(source) {
  const pattern = typeof source.getInlineConfigNodes === "function" ? ESLINT_DIRECTIVE : ANY_DIRECTIVE;
  return source.getAllComments().flatMap((comment) => {
    const directive = pattern.exec(comment.value);
    if (!directive) return [];
    const [, kind, rest] = directive;
    return [{ kind, rules: rest.split("--")[0].split(",").map((rule) => rule.trim()).filter(Boolean), comment }];
  });
}
