import type { BoardShape } from "../client/shapes.js";
import { fieldLabel } from "../client/shapes.js";

export type FieldOption = { readonly key: string; readonly title: string };

export type FieldDescription = {
  readonly key: string;
  readonly name: string;
  readonly type: string;
  readonly writable: boolean;
  readonly nullable?: boolean;
  readonly input?: string;
  readonly example?: unknown;
  readonly options?: readonly FieldOption[];
};

type FieldInput = { readonly nullable: boolean; readonly input: string; readonly example?: unknown };

const FIELD_INPUTS: ReadonlyMap<string, FieldInput> = new Map<string, FieldInput>([
  ["STRING", { nullable: true, input: "Text.", example: "Text" }],
  ["RICH_TEXT", { nullable: true, input: "Text, Markdown or simple HTML, stored as written.", example: "**Text**" }],
  ["NUMBER", { nullable: true, input: "A finite number.", example: 12.5 }],
  ["DATE_TIME", { nullable: true, input: "An ISO date-time with Z or an offset.", example: "2026-12-01T10:00:00Z" }],
  ["STATUS", { nullable: false, input: "One option, by key or title." }],
  ["TAG", { nullable: true, input: "An array of options, by key or title. An empty array clears the field." }],
  ["LINK", { nullable: false, input: "An object with url and displayText.", example: Object.freeze({ url: "https://example.com", displayText: "Example" }) }],
  ["PERSON", {
    nullable: true, input: "An object with users, by id or email, and teams, by id. An empty object clears the field.",
    example: Object.freeze({ users: Object.freeze([Object.freeze({ email: "name@example.com" })]) }),
  }],
  ["TIMELINE", {
    nullable: false, input: "An object with start and end, two ISO date-times with Z or an offset. The end is not before the start.",
    example: Object.freeze({ start: "2026-12-01T10:00:00Z", end: "2026-12-02T10:00:00Z" }),
  }],
]);

const OPTION_TYPES: ReadonlySet<string> = new Set(["STATUS", "TAG"]);

export function describeFields(board: Pick<BoardShape, "fields">): FieldDescription[] {
  return (board.fields ?? []).flatMap((field): FieldDescription[] => {
    if (typeof field?.key !== "string" || typeof field.type !== "string") return [];
    const { key, type } = field;
    const name = fieldLabel(field) ?? key;
    if (type === "DEPENDENCY") {
      return [{ key, name, type, writable: false, nullable: false, input: "The API accepts no value for this type." }];
    }
    const known = FIELD_INPUTS.get(type);
    if (!OPTION_TYPES.has(type)) return [{ key, name, type, writable: true, ...known }];
    const options = fieldOptions(field.configuration);
    const option = options.find(({ title }) => title !== "") ?? options[0];
    const value = option && (option.title || option.key);
    const example = value === undefined ? {} : { example: type === "TAG" ? Object.freeze([value]) : value };
    return [{ key, name, type, writable: true, ...known, ...example, options }];
  });
}

function fieldOptions(configuration: { readonly [key: string]: unknown } | undefined): FieldOption[] {
  const values = configuration?.["values"];
  return (Array.isArray(values) ? values : []).flatMap(value =>
    typeof value?.key === "string" && typeof value.title === "string" ? [{ key: value.key, title: value.title }] : []);
}
