// SDK exportItems and CLI items-export read the same response bytes from one
// loopback server and must write the same CSV bytes. The parity suite calls
// defineCsvParity with its SDK module and CLI binary; `npm run parity:test`
// runs it through scripts/test-cross-surface-parity.mjs.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { after, before, describe, test } from "node:test";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

// The items carry every ItemResponse key, per-field columns the board
// defines, integers above 2^53 (as JSON text, which neither side may round)
// and cells that need spreadsheet protection.
const ITEM_RESPONSE_KEYS = [
  "archived", "board", "commentCount", "createdAt", "createdBy", "deleted", "deletedAt", "fields", "fileCount", "group", "id",
  "parent", "ranking", "space", "subitems", "subscribedTeams", "subscribedUsers", "title",
];
const astral = String.fromCodePoint(0x1f600);
const big = "9007199254740993";
const int64Max = "9223372036854775807";
const board = JSON.stringify({ id: 2, title: "Roadmap", fields: [
  { key: "status-1", title: "Status", type: "STATUS" },
  { key: "status-2", title: "Status", type: "STATUS" },
  { key: "number-1", title: "=Budget", type: "NUMBER" },
  { key: "title-1", title: "title", type: "STRING" },
  { key: "people-1", title: `Owners ${astral}`, type: "PERSON" },
  { key: "late-1", title: 'Late, "quoted"', type: "STRING" },
] });

// One item as JSON text. `strings` are encoded; `literals` and `fields` are
// written as given, so a number keeps the spelling this file states.
function item(strings, literals, fields) {
  const parts = {
    archived: "false", board: '{"id":2,"title":"Roadmap"}', commentCount: "3", createdBy: `{"id":${big},"name":"=HYPERLINK(1)"}`,
    deleted: "null", deletedAt: "null", fileCount: "0", group: "7", parent: "null", space: "1", subitems: "null",
    subscribedTeams: "null", subscribedUsers: "[]", fields: `[${fields.join(",")}]`, ...literals,
    ...Object.fromEntries(Object.entries({ createdAt: "2026-11-29T10:00:00Z", ranking: "a0", ...strings }).map(([key, value]) => [key, JSON.stringify(value)])),
  };
  assert.deepEqual(Object.keys(parts).sort(), ITEM_RESPONSE_KEYS, "the fixture item carries every ItemResponse key");
  // Reverse order: neither side may depend on the order the API writes keys in.
  return `{${Object.keys(parts).sort().reverse().map((key) => `${JSON.stringify(key)}:${parts[key]}`).join(",")}}`;
}
const field = (key, title, value) => `{"key":${JSON.stringify(key)},"title":${JSON.stringify(title)},"type":"X","value":${value}}`;

const pages = [
  [
    item({ title: "=SUM(A1:A2)" }, { id: big, subscribedUsers: `[${big},12]`, commentCount: "1.0", group: `{"id":${int64Max},"title":"-Backlog"}` }, [
      field("status-1", "Status", '"+Open"'),
      field("number-1", "=Budget", big),
      field("title-1", "title", '"  -leading spaces"'),
      field("people-1", `Owners ${astral}`, `[{"name":${JSON.stringify('Ada, "Countess"')},"id":${int64Max}},{"id":5}]`),
      field("status-2", "Status", '"@Closed"'),
    ]),
    item({ title: "\tTabbed", ranking: 'line1\nline2, "quoted"', createdAt: " leading space" }, { id: "2", fileCount: "1e2", commentCount: "-0", archived: "true" }, [
      field("status-1", "Status", "null"),
      field("number-1", "=Budget", "1.50"),
      field("title-1", "title", '"plain"'),
      field("people-1", `Owners ${astral}`, "[]"),
      field("status-2", "Status", `{"b":{"z":${big},"a":"=x"},"a":[true,null]}`),
    ]),
  ],
  [
    item({ title: "@cmd", ranking: `r${astral}` }, { id: "3" }, [
      field("late-1", 'Late, "quoted"', '"=only on the second page"'),
      field("number-1", "=Budget", "-9223372036854775808"),
    ]),
  ],
];

export function defineCsvParity({ start, sdk, fetch, bin }) {
  describe("SDK exportItems and CLI items-export write the same CSV bytes", () => {
    let server;
    let base;
    const requested = [];
    before(async () => {
      await start();
      server = createServer((req, res) => {
        const url = new URL(req.url, "http://csv.local");
        const surface = (req.headers["user-agent"] ?? "").startsWith("plaky115-cli") ? "cli" : "sdk";
        requested.push(`${surface} ${url.pathname}${url.pathname.endsWith("/items") ? `?page=${url.searchParams.get("page")}` : ""}`);
        res.setHeader("content-type", "application/json");
        if (url.pathname === "/v1/public/spaces/1") return res.end('{"id":1,"title":"Ops"}');
        if (url.pathname === "/v1/public/spaces/1/boards/2") return res.end(board);
        if (url.pathname === "/v1/public/spaces/1/boards/2/items") {
          const page = Number(url.searchParams.get("page"));
          return res.end(`{"data":[${pages[page - 1].join(",")}],"hasMore":${page < pages.length}}`);
        }
        res.statusCode = 404;
        return res.end("{}");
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

    for (const safety of ["spreadsheet", "raw"]) {
      test(`csv safety ${safety}`, async () => {
        requested.length = 0;
        const { PlakyClient, exportItems } = sdk();
        const client = new PlakyClient({ apiKey: "test-api-key", serverURL: base, maxRetries: 0, fetch: fetch() });
        const fromSdk = await exportItems(client, { space: 1, board: 2, format: "csv", csvSafety: safety });
        const { stdout: fromCli } = await execFileAsync(bin(),
          ["--api-key", "ci-stub", "--server-url", base, "items-export", "--space-id", "1", "--board-id", "2", "--format", "csv", "--csv-safety", safety],
          { env: { ...process.env, PLAKY115_API_KEY: "", PLAKY115_API_KEY_AUTH: "" } });
        assert.equal(fromCli, fromSdk);

        // Both read both pages, and the output is the fixture, not an empty file.
        for (const surface of ["sdk", "cli"]) {
          for (const page of [1, 2]) {
            assert.ok(requested.includes(`${surface} /v1/public/spaces/1/boards/2/items?page=${page}`), `${surface} page ${page}: ${requested.join(" | ")}`);
          }
        }
        const protect = safety === "spreadsheet" ? "'" : "";
        assert.equal(fromCli.split("\n")[0], [
          ...ITEM_RESPONSE_KEYS.filter((key) => key !== "fields"),
          `${protect}=Budget`, '"Late, ""quoted"""', `Owners ${astral}`, "Status [status-1]", "Status [status-2]", "title [title-1]",
        ].join(","));
        assert.ok(fromCli.includes(`,${big},`) && fromCli.includes(int64Max) && fromCli.includes("-9223372036854775808"), "integers above 2^53 keep every digit");
        assert.ok(fromCli.includes(`,${protect}=SUM(A1:A2),`) && fromCli.includes(`,${protect}@cmd,`) && fromCli.includes(`${protect}+Open`), "formula-shaped cells");
        assert.ok(fromCli.includes(",1.0,") && fromCli.includes(",1e2,") && fromCli.includes(",1.50,") && fromCli.includes(",-0,"), "number spellings are kept");
        assert.equal(fromCli.endsWith("\n") && !fromCli.endsWith("\n\n"), true);
      });
    }
  });
}
