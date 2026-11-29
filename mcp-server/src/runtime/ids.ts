import { z } from "zod";

const MAX_INT64 = 9_223_372_036_854_775_807n;
const decimal = /^(0|[1-9]\d*)$/;

export const int64Id = z.union([
  z.string().max(19).regex(decimal, "identifier must be a canonical non-negative decimal string"),
  z.int().nonnegative(),
]).transform(String).refine(
  (value) => value.length <= 19 && BigInt(value) <= MAX_INT64,
  "identifier exceeds signed int64 range",
);
