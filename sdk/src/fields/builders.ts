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

const ISO_DATE_TIME = /^(\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,9})?)?(?:Z|[+-](?:0\d|1[0-7]):[0-5]\d)$/;

export function dateField(value: string | Date): string {
  const text = value instanceof Date && Number.isFinite(value.getTime()) ? value.toISOString() : value;
  const day = typeof text === "string" ? ISO_DATE_TIME.exec(text)?.[1] : undefined;
  const milliseconds = day === undefined ? NaN : Date.parse(day);
  if (typeof text !== "string" || !Number.isFinite(milliseconds) || new Date(milliseconds).toISOString().slice(0, 10) !== day) {
    throw new TypeError("Expected a Date or an ISO date-time with Z or an offset, such as 2026-12-01T10:00:00Z");
  }
  return text;
}

export function richTextField(value: string): string {
  return value;
}

export type TimelineFieldInput = { start: string | Date; end: string | Date };
export function timelineField(input: TimelineFieldInput): { start: string; end: string } {
  const start = dateField(input.start), end = dateField(input.end);
  if (Date.parse(end) < Date.parse(start)) throw new TypeError("timelineField: the end is before its start");
  return { start, end };
}

export type LinkFieldInput = { url: string; displayText?: string | undefined; text?: string | undefined };
export function linkField(input: LinkFieldInput): { url: string; displayText: string } {
  if (typeof input.url !== "string" || !input.url.trim()) throw new Error("linkField: url is required");
  if (input.displayText !== undefined && input.text !== undefined && input.displayText !== input.text) {
    throw new TypeError("linkField: conflicting displayText and text");
  }
  return { url: input.url, displayText: input.displayText ?? input.text ?? input.url };
}

export function numberField(value: number): number {
  if (!Number.isFinite(value)) throw new Error("numberField: value must be a finite number");
  return value;
}
