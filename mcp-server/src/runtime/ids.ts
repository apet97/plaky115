import { z } from "zod";
import { boundedArray } from "./bounded-array.js";

const MAX_INT64 = 9_223_372_036_854_775_807n;
const decimal = /^(0|[1-9]\d*)$/;

export const int64Id = z.union([
  z.string().max(19).regex(decimal, "identifier must be a canonical non-negative decimal string"),
  z.int().nonnegative(),
]).transform(String).refine(
  (value) => value.length <= 19 && BigInt(value) <= MAX_INT64,
  "identifier exceeds signed int64 range",
);

const int64IdArray = boundedArray(z.array(z.unknown().refine(
  (value) => int64Id.safeParse(value).success,
  "identifier must be a non-negative safe integer or a canonical decimal string within signed int64",
)));

/**
 * Checks the body properties that the operation metadata names as arrays of int64 IDs. An absent
 * property passes; null does not. The body is left as the caller wrote it, because the SDK
 * serializer writes each accepted ID as an exact JSON integer.
 */
export function int64IdArrays(names: readonly string[]) {
  return (body: Record<string, unknown>, ctx: z.RefinementCtx): void => {
    for (const name of names) {
      if (body[name] === undefined) continue;
      const result = int64IdArray.safeParse(body[name]);
      if (result.success) continue;
      for (const issue of result.error.issues) ctx.addIssue({ code: "custom", path: [name, ...issue.path], message: issue.message });
    }
  };
}
