import assert from "node:assert/strict";
import { test } from "node:test";
import {
  fieldValues,
  dateField, richTextField, omitUndefined,
  stringField,
  statusField,
  tagField,
  personField,
  timelineField,
  linkField,
  numberField,
  describeFields,
} from "../esm/index.js";

test("fieldValues is identity", () => {
  const v = fieldValues({ Status: "Done", Count: 7 });
  assert.deepEqual(v, { Status: "Done", Count: 7 });
});

test("stringField passes through", () => {
  assert.equal(stringField("hello"), "hello");
});

test("statusField accepts string or number", () => {
  assert.equal(statusField("Done"), "Done");
  assert.equal(statusField(3), 3);
});

test("tagField returns array as-is", () => {
  assert.deepEqual(tagField(["a", "b", 7]), ["a", "b", 7]);
});

test("personField normalizes numeric user/team refs to {id}", () => {
  const out = personField({ users: [1, { id: 2, email: "x@y" }], teams: [10, { id: 11, title: "Ops" }] });
  assert.deepEqual(out.users, [{ id: 1 }, { id: 2, email: "x@y" }]);
  assert.deepEqual(out.teams, [{ id: 10 }, { id: 11, title: "Ops" }]);
});

test("personField omits undefined collections", () => {
  const out = personField({ users: [1] });
  assert.ok(!("teams" in out));
});

test("timelineField requires both start and end, in that order", () => {
  const start = "2026-01-01T09:00:00Z", end = "2026-01-01T10:30:00+01:00";
  assert.deepEqual(timelineField({ start, end }), { start, end });
  assert.deepEqual(timelineField({ start, end: start }), { start, end: start });
  assert.throws(() => timelineField({ start: "", end }), TypeError);
  assert.throws(() => timelineField({ start }), TypeError);
  assert.throws(() => timelineField({ start: end, end: start }), /end is before its start/);
});

test("linkField requires url and shows it when no text is given", () => {
  assert.deepEqual(linkField({ url: "https://x" }), { url: "https://x", displayText: "https://x" });
  assert.deepEqual(linkField({ url: "https://x", displayText: "" }), { url: "https://x", displayText: "" });
  assert.throws(() => linkField({ url: "" }), /url is required/);
});

test("numberField rejects non-finite", () => {
  assert.equal(numberField(42), 42);
  assert.throws(() => numberField(NaN), /finite number/);
  assert.throws(() => numberField(Infinity), /finite number/);
});

test("person selectors keep exact IDs and require an ID or a non-empty label", () => {
  const id = "9223372036854775807";
  assert.deepEqual(personField({ users: [id, { email: "a@b" }], teams: ["0", { id }] }), {
    users: [{ id }, { email: "a@b" }], teams: [{ id: "0" }, { id }],
  });
  for (const ref of [{}, { id: null }, "01", "-1", 2 ** 53, { id: "9223372036854775808" }]) {
    assert.throws(() => personField({ users: [ref] }));
    assert.throws(() => personField({ teams: [ref] }));
  }
  assert.throws(() => personField({ users: [{ email: " " }] }));
  assert.throws(() => personField({ teams: [{ title: "" }] }));
});

test("date and timeline builders send only a date-time with a zone", () => {
  for (const date of ["2024-02-29T03:12:34Z", "2024-02-29T03:12:34.001Z", "2024-02-29T03:12:34.123456789Z", "2024-02-29T03:12+02:30", "2024-02-29T03:12+15:59", "2024-02-29T03:12-15:59"]) {
    assert.equal(dateField(date), date);
    assert.deepEqual(timelineField({ start: date, end: date }), { start: date, end: date });
  }
  const day = "2024-11-22T00:00:00Z";
  for (const bad of [
    "2024-02-29", "2024-02-29T03:12", "2024-02-29T03:12:34", "2024-02-29T03:12+0230", "2024-02-29 03:12Z", "2024-02-29T03:12:34.1234567890Z",
    "2024-02-29T03:12+16:00", "2024-02-29T03:12-16:00", "2024-02-29T03:12:60Z", "2024-02-29T24:00Z", "2025-02-29T03:12Z", "2024-06-31T03:12Z", "2024-01-30T25:11Z",
    "11/22/2024", "1709176354000", 1709176354000, "today", "", null, undefined, new Date(NaN), new Date(8.64e15),
  ]) {
    assert.throws(() => dateField(bad), TypeError);
    assert.throws(() => timelineField({ start: day, end: bad }), TypeError);
    assert.throws(() => timelineField({ start: bad, end: day }), TypeError);
  }
});

test("timelineField compares instants and not the text of its two ends", () => {
  const late = "2024-02-29T23:00:00-05:00", early = "2024-03-01T01:00:00+14:00";
  assert.deepEqual(timelineField({ start: early, end: late }), { start: early, end: late });
  assert.throws(() => timelineField({ start: late, end: early }), /end is before its start/);
});

test("date and timeline builders take a Date", () => {
  const start = new Date(Date.UTC(2024, 1, 29, 3, 12)), end = new Date(Date.UTC(2024, 2, 1));
  assert.equal(dateField(start), "2024-02-29T03:12:00.000Z");
  assert.deepEqual(timelineField({ start, end }), { start: "2024-02-29T03:12:00.000Z", end: "2024-03-01T00:00:00.000Z" });
  assert.throws(() => timelineField({ start: end, end: start }), /end is before its start/);
});

test("describeFields states what each field of a board accepts", () => {
  const values = [{ key: "0", title: "" }, { key: "1", title: "To do", color: "red", isFinal: false }];
  const board = { fields: [
    { id: 1, key: "status-1", name: "Status", type: "STATUS", configuration: { values, defaultValue: "0" } },
    { id: 2, key: "tag-1", name: "Tag", type: "TAG", configuration: { values: [{ key: 1, title: "number" }, "text", null, { key: "5" }, { key: "4", title: "Tag 1" }] } },
    { id: 3, key: "dependency-1", name: "Dependency", type: "DEPENDENCY", configuration: { mode: "STRICT", linkedAttributeKey: "timeline-1" } },
    { key: "new-1", title: "Later", type: "LATER_TYPE", configuration: { values: "none" } },
    { key: "status-2", type: "STATUS" }, { key: "x", name: "Proto", type: "constructor" }, { name: "keyless", type: "STRING" }, null,
  ] };
  assert.deepEqual(describeFields(board), [
    { key: "status-1", name: "Status", type: "STATUS", writable: true, nullable: false, input: "One option, by key or title.", example: "To do",
      options: [{ key: "0", title: "" }, { key: "1", title: "To do" }] },
    { key: "tag-1", name: "Tag", type: "TAG", writable: true, nullable: true, input: "An array of options, by key or title. An empty array clears the field.", example: ["Tag 1"],
      options: [{ key: "4", title: "Tag 1" }] },
    { key: "dependency-1", name: "Dependency", type: "DEPENDENCY", writable: false, nullable: false, input: "The API accepts no value for this type." },
    { key: "new-1", name: "Later", type: "LATER_TYPE", writable: true },
    { key: "status-2", name: "status-2", type: "STATUS", writable: true, nullable: false, input: "One option, by key or title.", options: [] },
    { key: "x", name: "Proto", type: "constructor", writable: true },
  ]);
  assert.deepEqual(describeFields({}), []);
});

test("the example of every described type is a value its builder sends", () => {
  const types = ["STRING", "RICH_TEXT", "NUMBER", "DATE_TIME", "STATUS", "TAG", "LINK", "PERSON", "TIMELINE"];
  const described = describeFields({ fields: types.map(type => ({ key: type, type, configuration: { values: [{ key: "1", title: "One" }] } })) });
  const build = {
    STRING: stringField, RICH_TEXT: richTextField, NUMBER: numberField, DATE_TIME: dateField, STATUS: statusField,
    TAG: tagField, LINK: linkField, PERSON: personField, TIMELINE: timelineField,
  };
  assert.deepEqual(described.map(({ type }) => type), types);
  for (const { type, example } of described) assert.deepEqual(build[type](example), example);
  assert.deepEqual(described.filter(({ nullable }) => !nullable).map(({ type }) => type), ["STATUS", "LINK", "TIMELINE"]);
  described[0].example = "changed";
  assert.throws(() => { described.find(({ type }) => type === "LINK").example.url = "changed"; }, TypeError);
});

test("link fields send displayText and rich text remains opaque", () => {
  for (const input of [{ text: "Label" }, { displayText: "Label" }, { text: "Label", displayText: "Label" }]) {
    assert.deepEqual(linkField({ url: "https://example.test", ...input }), { url: "https://example.test", displayText: "Label" });
  }
  assert.throws(() => linkField({ url: "https://example.test", text: "A", displayText: "B" }), /conflict/);
  assert.equal(richTextField("<p>Å</p>"), "<p>Å</p>");
});

test("omitUndefined preserves own prototype-named keys as data", () => {
  const result = omitUndefined({ ["__proto__"]: { a: 1 }, constructor: "field", absent: undefined });
  assert.equal(Object.hasOwn(result, "__proto__"), true);
  assert.deepEqual(result.__proto__, { a: 1 });
  assert.equal(result.a, undefined);
  assert.equal(result.constructor, "field");
  assert.equal(Object.hasOwn(result, "absent"), false);
});
