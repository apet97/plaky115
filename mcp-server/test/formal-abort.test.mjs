// Coupled trace for the MutationReceipts model: the dispatch guard behind NoDispatchAfterDisconnect.
// scripts/verify-formal.mjs binds this exact title.
import assert from "node:assert/strict";
import { test } from "node:test";
import { PlakyClient } from "plaky115";
import { createMutationAttempt } from "../esm/runtime/attempts.js";

function after(microtasks, action) {
  if (microtasks === 0) action();
  else queueMicrotask(() => after(microtasks - 1, action));
}

test("an abort at any microtask before dispatch sends no write and leaves an unattempted receipt", async () => {
  const outcomes = new Set();
  for (let microtasks = 0; microtasks <= 24; microtasks++) {
    const controller = new AbortController();
    let calls = 0;
    let dispatchedWhileAborted = false;
    const client = new PlakyClient({
      apiKey: "fixture",
      serverURL: "https://example.test",
      interceptors: { request: context => {
        after(microtasks, () => controller.abort());
        return context;
      } },
      fetch: async () => {
        calls++;
        dispatchedWhileAborted ||= controller.signal.aborted;
        await new Promise(resolve => setImmediate(resolve));
        return Response.json({ id: 1 }, { status: 201 });
      },
    });
    const attempt = createMutationAttempt(client, controller.signal);
    const outcome = await attempt.mutate({
      operation: "createItem", targetIds: { boardId: "2" },
      run: options => client.request({ method: "POST", path: "/items", body: {}, operationId: "createItem", expectedStatuses: [201] }, options),
    }).then(() => "completed", error => error.name);
    const { attempted, mayHaveCommitted, receipts } = attempt.snapshot();
    const label = `abort after ${microtasks} microtasks`;
    assert.equal(controller.signal.aborted, true, label);
    assert.equal(dispatchedWhileAborted, false, label);
    assert.equal(attempted, calls === 1, label);
    assert.equal(receipts.length, 1, label);
    if (calls === 0) {
      assert.equal(outcome, "PlakyAbortError", label);
      assert.deepEqual([receipts[0].status, receipts[0].phase, receipts[0].attempted, mayHaveCommitted], ["failed", "preflight", false, false], label);
    } else {
      assert.deepEqual([calls, outcome, receipts[0].status, receipts[0].attempted, mayHaveCommitted],
        [1, "PlakyAbortError", "ambiguous", true, true], label);
    }
    outcomes.add(calls);
  }
  assert.deepEqual([...outcomes].sort(), [0, 1]);
});
