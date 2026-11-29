import { idPathSegment } from "../client/path.js";
import type { ExactId } from "../client/shapes.js";
import { omitUndefined } from "./values.js";

export function stringField(value: string): string {
  return value;
}

export function statusField(value: string | number): string | number {
  return value;
}

export function tagField(values: Array<string | number>): Array<string | number> {
  return values;
}

export type PersonRef = ExactId | { id?: ExactId | undefined; email?: string | undefined };
export type TeamRef = ExactId | { id?: ExactId | undefined; title?: string | undefined };

export type PersonFieldInput = {
  users?: PersonRef[] | undefined;
  teams?: TeamRef[] | undefined;
};

export type PersonFieldOutput = {
  users?: Array<{ id?: ExactId | undefined; email?: string | undefined }> | undefined;
  teams?: Array<{ id?: ExactId | undefined; title?: string | undefined }> | undefined;
};

export function personField(input: PersonFieldInput): PersonFieldOutput {
  return omitUndefined({
    users: input.users?.map((user) => normalizeRef(user, "email")),
    teams: input.teams?.map((team) => normalizeRef(team, "title")),
  });
}

function normalizeRef<K extends "email" | "title">(ref: ExactId | ({ id?: ExactId | undefined } & Partial<Record<K, string | undefined>>), key: K) {
  if (typeof ref === "number" || typeof ref === "string") {
    idPathSegment(ref);
    return { id: ref };
  }
  if (!ref || typeof ref !== "object") throw new TypeError("Invalid person field selector");
  const id = ref.id;
  const label = ref[key];
  if (id !== undefined) idPathSegment(id);
  if ((id === undefined || label !== undefined) && (typeof label !== "string" || !label.trim())) {
    throw new TypeError(`Expected an id or non-empty ${key}`);
  }
  return omitUndefined({ id, [key]: label });
}

export function dateField(value: string): string {
  const match = typeof value === "string" && /^(\d{4}-\d{2}-\d{2})(?:T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-](?:[01]\d|2[0-3]):?[0-5]\d)?)?$/.exec(value);
  const day = match && match[1];
  const milliseconds = day ? Date.parse(day) : NaN;
  if (!Number.isFinite(milliseconds) || new Date(milliseconds).toISOString().slice(0, 10) !== day) {
    throw new TypeError("Expected an ISO date or date-time");
  }
  return value;
}

export function richTextField(value: string): string {
  return value;
}

export type TimelineFieldInput = { start: string; end: string };
export function timelineField(input: TimelineFieldInput): TimelineFieldInput {
  return { start: dateField(input.start), end: dateField(input.end) };
}

export type LinkFieldInput = { url: string; displayText?: string | undefined; text?: string | undefined };
export function linkField(input: LinkFieldInput): { url: string; displayText?: string } {
  if (typeof input.url !== "string" || !input.url.trim()) throw new Error("linkField: url is required");
  if (input.displayText !== undefined && input.text !== undefined && input.displayText !== input.text) {
    throw new TypeError("linkField: conflicting displayText and text");
  }
  const displayText = input.displayText ?? input.text;
  return displayText === undefined ? { url: input.url } : { url: input.url, displayText };
}

export function numberField(value: number): number {
  if (!Number.isFinite(value)) throw new Error("numberField: value must be a finite number");
  return value;
}
