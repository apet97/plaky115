import { z } from "zod";

const MAX_ISSUES = 8;

export function refuseInexactJson(root: unknown, ctx: z.RefinementCtx, base: readonly PropertyKey[] = []): boolean {
  let issues = 0;
  const open: Container[] = [];
  const report = (message: string, ...own: PropertyKey[]): void => {
    issues++;
    ctx.addIssue({ code: "custom", path: [...base, ...open.map(currentKey), ...own], message });
  };
  const visit = (value: unknown): void => {
    if (typeof value === "number") {
      if (Number.isInteger(value) && !Number.isSafeInteger(value)) {
        report("this integer cannot be carried exactly through JSON in this server; send it as a decimal string where the API accepts one");
      }
    } else if (Array.isArray(value)) {
      open.push({ value, keys: undefined, length: value.length, at: -1 });
    } else if (value !== null && typeof value === "object") {
      if (Object.hasOwn(value, "__proto__")) {
        report('the property name "__proto__" cannot be sent: copying the object would drop it and change the body', "__proto__");
      }
      const keys = Object.keys(value);
      open.push({ value: value as Record<PropertyKey, unknown>, keys, length: keys.length, at: -1 });
    }
  };
  visit(root);
  for (let inside = open.at(-1); inside !== undefined && issues < MAX_ISSUES; inside = open.at(-1)) {
    if (++inside.at >= inside.length) {
      open.pop();
      continue;
    }
    const key = currentKey(inside);
    if (key !== "__proto__") visit((inside.value as Record<PropertyKey, unknown>)[key]);
  }
  return issues === 0;
}

interface Container {
  readonly value: object;
  readonly keys: readonly string[] | undefined;
  readonly length: number;
  at: number;
}

function currentKey({ keys, at }: Container): string | number {
  return keys === undefined ? at : keys[at]!;
}

export function exactJson<T extends z.ZodType>(schema: T) {
  return z.preprocess((value, ctx) => {
    refuseInexactJson(value, ctx);
    return value;
  }, schema);
}
