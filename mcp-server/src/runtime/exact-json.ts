import { z } from "zod";

const MAX_ISSUES = 8;

/**
 * Refuses a JSON value this server could not send as the caller wrote it. It
 * must see the argument before any schema copies it, and it neither changes
 * nor replaces the value.
 *
 * - An own `__proto__` key: copying an object assigns that key instead of
 *   defining it, so the body would be sent without it.
 * - An integer outside the safe range: the JSON parser has already rounded
 *   it, so the digits the caller wrote are gone. Every double at or beyond
 *   2^53 is integer-valued, so `1e21` is refused too. Fractions and
 *   non-finite numbers are left to the checks that follow.
 *
 * The walk keeps its own stack, so nesting depth cannot overflow the call
 * stack, and it stops after eight findings.
 */
export function refuseInexactJson(root: unknown, ctx: z.RefinementCtx, base: readonly PropertyKey[] = []): boolean {
  let issues = 0;
  const report = (path: PropertyKey[], message: string): void => {
    issues++;
    ctx.addIssue({ code: "custom", path, message });
  };
  const pending: [value: unknown, path: PropertyKey[]][] = [[root, [...base]]];
  for (let next = pending.pop(); next !== undefined && issues < MAX_ISSUES; next = pending.pop()) {
    const [value, path] = next;
    if (typeof value === "number") {
      if (Number.isInteger(value) && !Number.isSafeInteger(value)) {
        report(path, "this integer cannot be carried exactly through JSON in this server; send it as a decimal string where the API accepts one");
      }
    } else if (Array.isArray(value)) {
      for (let index = value.length - 1; index >= 0; index--) pending.push([value[index], [...path, index]]);
    } else if (value !== null && typeof value === "object") {
      if (Object.hasOwn(value, "__proto__")) {
        report([...path, "__proto__"], 'the property name "__proto__" cannot be sent: copying the object would drop it and change the body');
      }
      const keys = Object.keys(value);
      for (let index = keys.length - 1; index >= 0; index--) {
        const key = keys[index]!;
        if (key !== "__proto__") pending.push([(value as Record<string, unknown>)[key], [...path, key]]);
      }
    }
  }
  return issues === 0;
}

/** Wraps a request-body schema so the check above runs on the caller's own value, ahead of the schema. */
export function exactJson<T extends z.ZodType>(schema: T) {
  return z.preprocess((value, ctx) => {
    refuseInexactJson(value, ctx);
    return value;
  }, schema);
}
