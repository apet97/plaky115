export type FieldValues = Record<string, unknown>;

export function fieldValues<T extends FieldValues>(values: T): T {
  return values;
}

export function omitUndefined<T extends Record<string, unknown>>(input: T): Partial<T> {
  return Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined)) as Partial<T>;
}
