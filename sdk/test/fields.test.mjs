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

test("timelineField requires both start and end", () => {
  assert.deepEqual(timelineField({ start: "2026-01-01", end: "2026-01-31" }), { start: "2026-01-01", end: "2026-01-31" });
  assert.throws(() => timelineField({ start: "", end: "x" }), /ISO date/);
});

test("linkField requires url", () => {
  assert.deepEqual(linkField({ url: "https://x" }), { url: "https://x" });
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

test("date and timeline builders validate calendar days and ISO date-times", () => {
  for (const date of ["2024-02-29", "2024-02-29T03:12:34.001Z", "2024-02-29T03:12+02:30"]) {
    assert.equal(dateField(date), date);
    assert.deepEqual(timelineField({ start: date, end: date }), { start: date, end: date });
  }
  for (const bad of ["2025-02-29", "2024-06-31", "11/22/2024", "2024-01-30T25:11Z", "today"]) {
    assert.throws(() => dateField(bad));
    assert.throws(() => timelineField({ start: "2024-11-22", end: bad }));
    assert.throws(() => timelineField({ start: bad, end: "2024-11-22" }));
  }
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
