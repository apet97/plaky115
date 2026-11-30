import assert from "node:assert/strict";
import { inspect } from "node:util";
import { test } from "node:test";
import { PlakyClient, PlakyDecodeError, PlakyPermissionError, normalizeUploadMediaType } from "../esm/index.js";

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function clientWith(fetch, options = {}) {
  return new PlakyClient({
    apiKey: "test-api-key",
    serverURL: "https://example.test/proxy/plaky",
    fetch,
    ...options,
  });
}

test("itemFiles.upload sends exactly one named FormData part and returns the 201 file", async () => {
  let request;
  const client = clientWith(async (_url, init) => {
    request = { init, headers: new Headers(init.headers) };
    return json({ id: 7, name: "report.pdf", extension: "pdf", fileType: "PDF", size: 7 }, 201);
  });
  const source = new Blob(["payload"], { type: "application/pdf" });

  const uploaded = await client.itemFiles.upload({
    spaceId: 1,
    boardId: 2,
    itemId: 3,
    file: source,
    fileName: "report.pdf",
    idempotencyKey: "upload-key",
  });

  assert.equal(request.init.method, "POST");
  assert.ok(request.init.body instanceof FormData);
  assert.deepEqual([...request.init.body.keys()], ["file"]);
  const [part] = request.init.body.getAll("file");
  assert.ok(part instanceof Blob);
  assert.equal(part.name, "report.pdf");
  assert.equal(part.type, "application/pdf");
  assert.equal(await part.text(), "payload");
  assert.equal(request.headers.get("content-type"), null);
  assert.equal(request.headers.get("idempotency-key"), "upload-key");
  assert.equal(uploaded.id, 7);
});

test("itemFiles.list returns the official bare array without pagination", async () => {
  let request;
  const files = [{ id: 1, name: "one.txt" }, { id: 2, name: "two.txt" }];
  const client = clientWith(async (url, init) => {
    request = { url: new URL(url.toString()), init };
    return json(files);
  });

  const result = await client.itemFiles.list({ spaceId: 1, boardId: 2, itemId: 3 });
  assert.ok(Array.isArray(result));
  assert.deepEqual(result, files);
  assert.equal(request.init.method, "GET");
  assert.equal(request.url.pathname, "/proxy/plaky/v1/public/spaces/1/boards/2/items/3/files");
  assert.equal("data" in result, false);
});

test("itemFiles.get preserves every exact int64 path identifier", async () => {
  let pathname;
  const client = clientWith(async (url) => {
    pathname = new URL(url.toString()).pathname;
    return json({ id: 4, name: "file.txt" });
  });

  const file = await client.itemFiles.get({
    spaceId: "9223372036854775807",
    boardId: "9007199254740992",
    itemId: "3",
    itemFileId: "4",
  });
  assert.equal(pathname, "/proxy/plaky/v1/public/spaces/9223372036854775807/boards/9007199254740992/items/3/files/4");
  assert.equal(file.id, 4);
});

test("itemFiles.getDownload returns signed metadata without following or logging the URL", async (t) => {
  let fetchCalls = 0;
  const consoleCalls = [];
  for (const method of ["log", "warn", "error"]) {
    t.mock.method(console, method, (...args) => consoleCalls.push(args));
  }
  const signedURL = "https://download.example.test/signed?secret=opaque";
  const client = clientWith(async (url, init) => {
    fetchCalls++;
    assert.equal(init.method, "GET");
    assert.match(url.toString(), /\/files\/4\/download$/);
    return json({ url: signedURL, expiresInSeconds: 120 });
  });

  const result = await client.itemFiles.getDownload({ spaceId: 1, boardId: 2, itemId: 3, itemFileId: 4 });
  assert.deepEqual(result, { url: signedURL, expiresInSeconds: 120 });
  assert.equal(fetchCalls, 1);
  assert.equal(consoleCalls.flat().includes(signedURL), false);
});

test("itemFiles.update sends JSON and forwards an explicit options idempotency key", async () => {
  let request;
  const client = clientWith(async (_url, init) => {
    request = { init, headers: new Headers(init.headers) };
    return json({ id: 4, name: "renamed.txt", description: "Current" });
  });

  const file = await client.itemFiles.update(
    { spaceId: 1, boardId: 2, itemId: 3, itemFileId: 4, body: { name: "renamed.txt", description: "Current" } },
    { idempotencyKey: "update-file-key" },
  );
  assert.equal(request.init.method, "PUT");
  assert.equal(request.headers.get("content-type"), "application/json");
  assert.equal(request.headers.get("idempotency-key"), "update-file-key");
  assert.deepEqual(JSON.parse(request.init.body), { name: "renamed.txt", description: "Current" });
  assert.equal(file.name, "renamed.txt");
});

test("itemFiles.delete is bodyless void", async () => {
  let request;
  const client = clientWith(async (_url, init) => {
    request = { init, headers: new Headers(init.headers) };
    return new Response(null, { status: 200 });
  });

  assert.equal(await client.itemFiles.delete({ spaceId: 1, boardId: 2, itemId: 3, itemFileId: 4 }), undefined);
  assert.equal(request.init.method, "DELETE");
  assert.equal(request.init.body, undefined);
  assert.equal(request.headers.get("content-type"), null);
  assert.equal(request.headers.get("idempotency-key"), null);
});

test("itemFiles mutations make one fetch on failure even with an explicit key", async () => {
  let fetchCalls = 0;
  const client = clientWith(async () => {
    fetchCalls++;
    return json({ message: "upload failed" }, 500);
  }, { maxRetries: 2 });

  await assert.rejects(
    client.itemFiles.upload({
      spaceId: 1,
      boardId: 2,
      itemId: 3,
      file: new Blob(["x"]),
      idempotencyKey: "stable-upload-key",
    }),
    /upload failed/,
  );
  assert.equal(fetchCalls, 1);
});

test("implicit File names are validated once and live uploads do not read bytes for hashing", async () => {
  const names = [];
  const client = clientWith(async (_url, init) => {
    names.push(init.body.get("file").name);
    return json({ id: 7 }, 201);
  });
  const scope = { spaceId: 1, boardId: 2, itemId: 3 };
  await assert.rejects(client.itemFiles.upload({ ...scope, file: new File(["x"], "bad/name") }), /fileName/);
  const file = new File(["x"], "résumé.txt", { type: 'text/plain; label="a=b"' });
  file.arrayBuffer = () => assert.fail("unexpected live hash");
  await client.itemFiles.upload({ ...scope, file });
  await client.itemFiles.upload({ ...scope, file, fileName: "override.txt" });
  assert.deepEqual(names, ["résumé.txt", "override.txt"]);
  assert.equal(normalizeUploadMediaType('text/plain; label="a=b;c=d"'), 'text/plain;label="a=b;c=d"');
  assert.throws(() => normalizeUploadMediaType("text/plain; label=a=b"));
});

test("both download accessors require an HTTPS URL and a canonical expiry without exposing rejected data", async () => {
  const scope = { spaceId: 1, boardId: 2, itemId: 3, itemFileId: 4 };
  const marker = "private-marker";
  for (const body of [
    {}, { url: "/relative" }, { url: "data:text/plain,private-marker" }, { url: "https://" },
    { url: "http://example.test/private-marker" }, { url: [] },
    ...[-1, "01", "9223372036854775808", null, {}].map(expiresInSeconds => ({ url: "https://example.test/private-marker", expiresInSeconds })),
  ]) {
    const client = clientWith(async () => json(body));
    for (const method of ["getDownload", "getDownloadLink"]) {
      await assert.rejects(client.itemFiles[method](scope), (err) =>
        err instanceof PlakyDecodeError && !err.message.includes(marker) && err.cause === undefined);
    }
  }
  const client = clientWith(async () => new Response('{"url":"https://example.test/file","expiresInSeconds":9223372036854775807}'));
  assert.equal((await client.itemFiles.getDownloadLink(scope)).expiresInSeconds, "9223372036854775807");
});

test("download link failures suppress reflected capabilities in errors and diagnostics", async () => {
  const secret = "https://download.example.test/file?signature=fixture";
  const client = clientWith(async () => Response.json({ message: secret, errorCode: secret }, {
    status: 403, headers: { "x-request-id": secret },
  }));
  const params = { spaceId: 1, boardId: 2, itemId: 3, itemFileId: 4 };
  await assert.rejects(client.itemFiles.getDownloadLink(params), error => {
    assert.ok(error instanceof PlakyPermissionError);
    assert.equal(error.status, 403);
    assert.equal(error.message, "Item file download failed.");
    assert.equal(error.headers.has("x-request-id"), false);
    assert.deepEqual([error.body, error.code, error.requestId], [undefined, undefined, undefined]);
    for (const text of [error.message, JSON.stringify(error.problem ?? {}), JSON.stringify(error), inspect(error)]) {
      assert.equal(text.includes(secret), false);
    }
    return true;
  });
  const malformed = clientWith(async () => new Response(`{"url":"${secret}"`, {
    status: 200, headers: { "content-type": "application/json", "x-request-id": secret },
  }));
  await assert.rejects(malformed.itemFiles.getDownloadLink(params), error => {
    assert.ok(error instanceof PlakyDecodeError);
    assert.equal(error.status, 200);
    assert.equal(error.cause, undefined);
    assert.equal(error.requestId, undefined);
    for (const text of [error.message, JSON.stringify(error), inspect(error)]) {
      assert.equal(text.includes(secret), false);
    }
    return true;
  });
});

test("dot-segment file names are rejected before an upload or rename is sent", async () => {
  let fetchCalls = 0;
  const client = clientWith(async () => {
    fetchCalls++;
    return json({ id: 7 }, 201);
  });
  const scope = { spaceId: 1, boardId: 2, itemId: 3 };
  for (const name of [".", ".."]) {
    await assert.rejects(client.itemFiles.upload({ ...scope, file: new Blob(["x"]), fileName: name }), /fileName/);
    await assert.rejects(client.itemFiles.upload({ ...scope, file: new File(["x"], name) }), /fileName/);
    await assert.rejects(async () => client.itemFiles.update({ ...scope, itemFileId: 4, body: { name } }), /fileName/);
  }
  assert.equal(fetchCalls, 0);
});

test("an upload ignores a Content-Type inherited from client or request headers", async () => {
  const sent = [];
  const client = clientWith(async (_url, init) => {
    sent.push(new Headers(init.headers).get("content-type"));
    return json({ id: 7 }, 201);
  }, { headers: { "Content-Type": "application/json" } });
  const params = { spaceId: 1, boardId: 2, itemId: 3, file: new Blob(["x"]), fileName: "a.txt" };
  await client.itemFiles.upload(params);
  await client.itemFiles.upload(params, { headers: { "content-type": "text/plain" } });
  assert.deepEqual(sent, [null, null]);
});

test("a media type the multipart part cannot carry is refused instead of being replaced by the default", () => {
  // A Blob keeps a type only when every character is in U+0020 to U+007E; otherwise the part is sent as application/octet-stream.
  for (const contentType of ['text/plain; x="a\ud800b"', 'text/plain; x="café"', 'text/plain; x="\u{1f600}"', 'text/plain; x="�"']) {
    assert.equal(new Blob(["x"], { type: contentType }).type, "");
    assert.throws(() => normalizeUploadMediaType(contentType),
      error => error.name === "UploadValidationError" && error.code === "invalid-media-type" && !error.message.includes("\ud800"));
  }
  for (const contentType of ["text/plain; charset=utf-8", 'text/plain; x="a ~ quoted \\" value"', "application/vnd.fixture+json"]) {
    const mediaType = normalizeUploadMediaType(contentType);
    assert.equal(new Blob(["x"], { type: mediaType }).type, mediaType);
  }
});

test("the cost of judging a media type grows with its length and no faster", () => {
  const spaces = " ".repeat(64_000);
  const started = performance.now();
  for (const contentType of [`a${spaces}b`, `text/plain${spaces}x;a=b`, `text/plain;${spaces}`, `text/plain;a=${spaces}b c`, `text/plain;a="${spaces}`]) {
    assert.throws(() => normalizeUploadMediaType(contentType), { code: "invalid-media-type" });
  }
  assert.equal(normalizeUploadMediaType(`text/plain${spaces};${spaces}a=b`), "text/plain;a=b");
  assert.ok(performance.now() - started < 1_000);
});

test("a given contentType is sent or refused, never dropped", async () => {
  const parts = [];
  const client = clientWith(async (_url, init) => {
    parts.push(/^content-type: (.*)\r$/im.exec(await new Response(init.body).text())?.[1]);
    return json({ id: 7 }, 201);
  });
  const upload = (contentType, type = "image/png") =>
    client.itemFiles.upload({ spaceId: 1, boardId: 2, itemId: 3, file: new Blob(["x"], { type }), fileName: "a.txt", contentType });
  await upload("text/plain");
  await upload("Text/CSV; header=Present");
  await upload(undefined);
  await upload(undefined, "");
  assert.deepEqual(parts, ["text/plain", "text/csv;header=present", "image/png", "application/octet-stream"]);
  // String.prototype.trim also removes these, so they must be refused before it runs.
  for (const contentType of ["", " ", "text", null, "\u00a0text/plain", "text/plain\ufeff", "text/plain;\u2003a=b", "text/plain;a=b\u00a0", "text/plain\n"]) {
    await assert.rejects(upload(contentType), { name: "UploadValidationError", code: "invalid-media-type", path: "contentType" }, JSON.stringify(contentType));
  }
  assert.equal(parts.length, 4);
});

test("optional spaces around the ; of a media type parameter are accepted and one spelling is sent", async () => {
  const parts = [];
  const client = clientWith(async (_url, init) => {
    // The multipart text fetch would put on the wire.
    parts.push(/^content-type: (.*)\r$/im.exec(await new Response(init.body).text())?.[1]);
    return json({ id: 7 }, 201);
  });
  const spellings = ["text/plain ; charset=utf-8", "text/plain  ;  charset=utf-8", " TEXT/Plain ;Charset=utf-8 ", "text/plain;charset=utf-8", "text/plain; charset=utf-8"];
  for (const contentType of spellings) {
    assert.equal(normalizeUploadMediaType(contentType), "text/plain;charset=utf-8", contentType);
    await client.itemFiles.upload({ spaceId: 1, boardId: 2, itemId: 3, file: new Blob(["x"], { type: contentType }), fileName: "a.txt" });
  }
  assert.deepEqual(parts, spellings.map(() => "text/plain;charset=utf-8"));
  assert.equal(normalizeUploadMediaType('text/plain ; a=1 ; b="x ; y" '), 'text/plain;a=1;b="x ; y"');

  // A space is optional only around the ; that starts a parameter. A tab is a control character here.
  const refused = [
    "text /plain", "text/ plain", "te xt/plain", "text/pl ain;charset=utf-8", "text/plain ;", " ; charset=utf-8", "text/plain ; ; charset=utf-8",
    "text/plain ;charset=utf-8", "text/plain\t;charset=utf-8", "text/plain ; charset=utf-8",
  ];
  for (const contentType of refused) {
    assert.throws(() => normalizeUploadMediaType(contentType), error => error.name === "UploadValidationError" && error.code === "invalid-media-type", JSON.stringify(contentType));
  }
});
