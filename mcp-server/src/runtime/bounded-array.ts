import { z } from "zod";

const MAX_REPORTED_ELEMENTS = 8;

export function boundedArray<T extends z.ZodArray<z.ZodType>>(array: T) {
  return z.preprocess((value, ctx) => {
    if (!Array.isArray(value)) return value;
    let bad = 0;
    for (let index = 0; index < value.length && bad < MAX_REPORTED_ELEMENTS; index++) {
      const result = array.element.safeParse(value[index]);
      if (result.success) continue;
      bad++;
      for (const issue of result.error.issues) {
        ctx.addIssue({ code: "custom", path: [index, ...issue.path], message: issue.message });
      }
    }
    return value;
  }, array).nonoptional();
}
