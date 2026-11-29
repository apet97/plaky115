import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { Worker } from "node:worker_threads";
import { PlakyClient, redact, redactRecord } from "../esm/index.js";

const corpusPath = new URL("../../test/fixtures/security/plaky-configured-key-cases.json", import.meta.url);
const corpusSource = await readFile(corpusPath, "utf8");
const corpus = JSON.parse(corpusSource);
const cases = corpus.cases.map((entry) => {
  const padding = "a".repeat(entry.inputPadding ?? 0);
  return {
    name: entry.name,
    key: entry.keyParts.join(""),
    input: padding + entry.inputParts.join(""),
    expected: padding + entry.expectedParts.join(""),
  };
});

// The SDK remembers configured keys for the life of the module and offers no
// reset, so each run configures its keys in a worker, which loads its own copy.
const sdkUrl = new URL("../esm/index.js", import.meta.url).href;
const workerSource = `
  const { parentPort, workerData } = require("node:worker_threads");
  import(workerData.sdkUrl).then(({ PlakyClient, redact }) => {
    for (const apiKey of workerData.keys) new PlakyClient({ apiKey });
    parentPort.postMessage(workerData.inputs.map((input) => redact(input)));
  });
`;

function redactWithKeys(keys, inputs) {
  const worker = new Worker(workerSource, { eval: true, workerData: { sdkUrl, keys, inputs } });
  return new Promise((resolve, reject) => {
    worker.once("message", resolve);
    worker.once("error", reject);
    worker.once("exit", (code) => reject(new Error(`worker exited with ${code} before answering`)));
  });
}

test("the configured-key corpus is the one this loader expects", () => {
  assert.doesNotMatch(corpusSource, /plk_[A-Za-z0-9_-]+/);
  assert.equal(corpus.marker, redact(["pl", "k_", "corpus"].join("")));
  assert.ok(cases.length >= 18, String(cases.length));
  assert.equal(new Set(cases.map((entry) => entry.name)).size, cases.length);
  for (const entry of cases) assert.ok(entry.key.trim() !== "" && entry.input !== "", entry.name);
});

test("redact follows the shared configured-key corpus with only that case's key configured", async () => {
  const actual = await Promise.all(cases.map(async (entry) => (await redactWithKeys([entry.key], [entry.input]))[0]));
  assert.deepEqual(
    Object.fromEntries(cases.map((entry, index) => [entry.name, actual[index]])),
    Object.fromEntries(cases.map((entry) => [entry.name, entry.expected])),
  );
});

for (const [order, keys] of [["file order", cases.map((entry) => entry.key)], ["reverse order", cases.map((entry) => entry.key).reverse()]]) {
  test(`redact follows the shared configured-key corpus with every key configured in ${order}`, async () => {
    const actual = await redactWithKeys(keys, cases.map((entry) => entry.input));
    assert.deepEqual(
      Object.fromEntries(cases.map((entry, index) => [entry.name, actual[index]])),
      Object.fromEntries(cases.map((entry) => [entry.name, entry.expected])),
    );
  });
}

// The corpus case digits-only-key-in-text is a plain-text case: redact() does
// not know JSON and replaces the key's digits inside the number. The tests
// below hold redactRecord to the structured rule for the same key and text.
test("redactRecord keeps the number that the plain-text digits-only case rewrites", () => {
  const { key, input, expected } = cases.find((entry) => entry.name === "digits-only-key-in-text");
  const marker = corpus.marker;
  new PlakyClient({ apiKey: key });
  const json = input.slice(input.indexOf("{"));
  const id = JSON.parse(json).id;
  assert.equal(typeof id, "number");
  assert.ok(String(id).includes(key) && String(id) !== key);

  assert.equal(redact(input), expected);
  assert.throws(() => JSON.parse(redact(json)), SyntaxError);

  assert.equal(JSON.stringify(redactRecord(JSON.parse(json))), json);
  assert.deepEqual(redactRecord({ id, ids: [id, String(id), -id], nested: { [String(id)]: id } }),
    { id, ids: [id, String(id), -id], nested: { [String(id)]: id } });
  assert.deepEqual(redactRecord({ message: input }), { message: expected });
  assert.deepEqual(redactRecord({ id: Number(key), text: key, [key]: 1 }), { id: marker, text: marker, [marker]: 1 });
});
