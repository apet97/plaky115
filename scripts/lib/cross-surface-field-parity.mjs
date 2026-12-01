import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { after, before, describe, test } from "node:test";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const options = (...titles) => ({ values: titles.map((title, index) => ({ key: String(index), title, color: "red" })) });
const field = (key, type, rest = {}) => ({ id: 7, key, name: `Field ${key}`, type, description: null, configuration: {}, ...rest });

const board = {
  id: 2, title: "Board",
  fields: [
    ...["STRING", "RICH_TEXT", "NUMBER", "DATE_TIME", "LINK", "PERSON", "TIMELINE", "DEPENDENCY"].map((type) => field(type.toLowerCase(), type)),
    field("status-1", "STATUS", { configuration: options("", "To do", "Done") }),
    field("status-2", "STATUS", { configuration: options("", "") }),
    field("status-3", "STATUS", { configuration: {} }),
    field("status-4", "STATUS", { configuration: { values: [{ key: 1, title: "number" }, "text", null, { key: "5" }, { key: "6", title: "kept" }] } }),
    field("tag-1", "TAG", { configuration: options("Tag 1", "Tag 2") }),
    field("tag-2", "TAG", { configuration: null }),
    field("later-1", "LATER_TYPE", { configuration: options("ignored") }),
    field("proto-1", "constructor"),
    field("title-1", "STRING", { name: undefined, title: "Titled" }),
    { id: 8, name: "No key", type: "STRING" },
    { id: 9, key: "no-type", name: "No type" },
  ],
};

export function defineFieldParity({ start, sdk, bin }) {
  describe("SDK describeFields and CLI fields-list describe the same fields", () => {
    let server;
    let base;
    before(async () => {
      await start();
      server = createServer((_req, res) => {
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify(board));
      });
      await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", resolve);
      });
      base = `http://127.0.0.1:${server.address().port}`;
    });
    after(async () => {
      if (server?.listening) await new Promise((resolve) => server.close(resolve));
    });

    test("every field type and malformed definition", async () => {
      const { stdout } = await execFileAsync(bin(), ["--server-url", base, "fields-list", "--space-id", "1", "--board-id", "2"],
        { env: { ...process.env, PLAKY115_API_KEY: "ci-stub-key", PLAKY115_API_KEY_AUTH: "" } });
      const rows = JSON.parse(stdout);
      assert.equal(rows.length, board.fields.length);
      const described = rows.filter((row) => "writable" in row).map(({ key, label, type, writable, nullable, input, example, options: listed }) =>
        ({ key, name: label, type, writable, nullable, input, example, options: listed }));
      const expected = sdk().describeFields(board).map(({ key, name, type, writable, nullable, input, example, options: listed }) =>
        ({ key, name, type, writable, nullable, input, example, options: listed }));
      assert.deepEqual(described, expected);
      assert.equal(expected.length, board.fields.length - 2);
      assert.equal(expected.find(({ key }) => key === "status-4").example, "kept");
    });
  });
}
