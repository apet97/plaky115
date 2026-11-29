import assert from "node:assert/strict";
import { test } from "node:test";
import { inspect } from "node:util";
import { buildHeaders, buildUrl, mergeHeadersInto, serializeBody } from "../esm/runtime/internal/request-builders.js";

test("buildUrl appends array query params without losing values", () => {
  const url = new URL(buildUrl("https://example.test", "/v1/items", { tag: ["a/b", "c"], page: 2 }));
  assert.deepEqual(url.searchParams.getAll("tag"), ["a/b", "c"]);
  assert.equal(url.searchParams.get("page"), "2");
});

test("buildUrl comma-joins explode:false expand into a single param", () => {
  const raw = buildUrl("https://example.test", "/v1/items", { expand: ["group", "createdBy"], page: 1 });
  const url = new URL(raw);
  assert.equal(url.searchParams.get("expand"), "group,createdBy");
  assert.deepEqual(url.searchParams.getAll("expand"), ["group,createdBy"]);
  assert.equal(url.searchParams.get("page"), "1");
  assert.match(raw, /[?&]expand=group%2CcreatedBy(?:&|$)/);
});

test("buildUrl serializes a single-value expand without a trailing comma", () => {
  const url = new URL(buildUrl("https://example.test", "/v1/items", { expand: ["fields"] }));
  assert.equal(url.searchParams.get("expand"), "fields");
});

test("buildUrl omits an empty expand array", () => {
  const url = new URL(buildUrl("https://example.test", "/v1/items", { expand: [] }));
  assert.equal(url.searchParams.has("expand"), false);
});

test("mergeHeadersInto deletes a default header when override value is empty", () => {
  const headers = new Headers({ "X-Trace": "client", Accept: "application/json" });
  mergeHeadersInto(headers, { "X-Trace": "" });
  assert.equal(headers.get("x-trace"), null);
  assert.equal(headers.get("accept"), "application/json");
});

test("serializeBody leaves BodyInit values untouched", () => {
  const headers = new Headers();
  const params = new URLSearchParams([["a", "1"]]);
  const body = serializeBody(params, headers);
  assert.equal(body, params);
  assert.equal(headers.get("content-type"), null);
});

test("buildHeaders resolves auth and custom header providers", async () => {
  const headers = await buildHeaders(
    { method: "POST", path: "/v1/items", body: { title: "x" } },
    {
      apiKey: async () => "test-api-key",
      serverURL: "https://example.test",
      headers: async () => ({ "X-App": "sdk" }),
      idempotencyKey: "idem_1",
      userAgent: "plaky-test",
    },
  );

  assert.equal(headers.get("x-api-key"), "test-api-key");
  assert.equal(headers.get("x-app"), "sdk");
  assert.equal(headers.get("idempotency-key"), "idem_1");
  assert.equal(headers.get("user-agent"), "plaky-test");
  assert.equal(headers.get("content-type"), "application/json");
});

test("buildHeaders rejects whitespace provider keys without exposing their value", async () => {
  let providerCalls = 0;
  await assert.rejects(
    buildHeaders(
      { method: "GET", path: "/v1/items" },
      {
        apiKey: async () => {
          providerCalls++;
          return " \t secret-marker \n".replace("secret-marker", "");
        },
        serverURL: "https://example.test",
      },
    ),
    (error) => {
      assert.doesNotMatch(error.message, /secret-marker/);
      assert.match(error.message, /api key/i);
      return true;
    },
  );
  assert.equal(providerCalls, 1);
});

test("buildHeaders propagates provider rejection", async () => {
  const providerError = new Error("provider unavailable");
  await assert.rejects(
    buildHeaders(
      { method: "GET", path: "/v1/items" },
      { apiKey: async () => { throw providerError; }, serverURL: "https://example.test" },
    ),
    (error) => error === providerError,
  );
});

test("buildHeaders rejects an API key that cannot be a header value without echoing it", async () => {
  for (const apiKey of ["first-secret-marker\nsecond-secret-marker", "secret-marker\u0000", "secret-marker\u2028"]) {
    for (const provided of [apiKey, async () => apiKey]) {
      await assert.rejects(
        buildHeaders({ method: "GET", path: "/v1/items" }, { apiKey: provided, serverURL: "https://example.test" }),
        (error) => {
          assert.match(error.message, /api key/i);
          assert.doesNotMatch(inspect(error), /secret-marker/);
          return true;
        },
      );
    }
  }
});
