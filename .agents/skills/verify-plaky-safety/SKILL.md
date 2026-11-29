---
name: verify-plaky-safety
description: Check write retries, dry runs, mutation receipts, and installer replacement in plaky115 when changing dispatch, workflow authorization, MCP result delivery, MCP HTTP admission or disconnect handling, backup handling, or interruption recovery.
---

# Verify Plaky mutation and installer safety

From the repository root, use Node 22.12 or later, the installed SDK and MCP dependencies, Java 21, and the TLA+ tools v1.7.4 jar. The verifier checks SHA-256 `936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88` and TLC 2.19. It builds both packages, dispatches to fixtures, serves MCP over loopback HTTP listeners on ephemeral ports and exercises the shell installer in temporary directories.

## Run the check

1. Read the coverage record and compare the product paths with the sync commit. Follow any moved code through the resolver, dispatch, receipt publication and installer filesystem boundaries.
2. Set `TLA2TOOLS_JAR` to the pinned jar if it lives outside the default user cache. Run both commands in order.

   ```sh
   export TLA2TOOLS_JAR="${TLA2TOOLS_JAR:-$HOME/.cache/tla2tools/v1.7.4/tla2tools.jar}"
   npm run verify:formal
   npm run verify:formal:test
   ```

3. Check that both commands exit zero, the baselines exhaust all fourteen invariants, both control references have the same state counts as their baselines, and each of the 27 control runs produces exit 12, the intended invariant name and a counterexample. Record runtime skips separately. The bulk PATCH-to-GET control runs twice, once per invariant. The named SDK, MCP, loopback HTTP and shell fixtures must execute. The HTTP traces have no skip path. The PowerShell runtime fixture requires `pwsh` 7.2 or later and its source-order check runs on every host.
4. To inspect a counterexample, run `npm run verify:formal -- --models` for baseline traces or `npm run verify:formal -- --mutants` for control traces. Follow the changing call index, dispatch count and receipts, or the public executable, staged bytes and backup of the selected transaction. Replay the corresponding implementation case with `npm run verify:formal -- --traces`. A baseline violation makes the gate fail even when all remaining invariants pass.

## Properties

In the first seven rows a receipt is delivered when `invokeTool` returns it to the MCP protocol layer, or when the SDK returns it to its caller. The last two MutationReceipts rows cover the step from that result to the stdio or HTTP response.

| Invariant | Property | Harm if broken |
| --- | --- | --- |
| SingleWriteDispatch | Only the declared method reaches fetch. Each write index is dispatched at most once. | A timeout or retryable HTTP status can duplicate a write. |
| DryRunAndDeniedZeroWrites | Every wire request during a preview must be a read. A caller of a tool outside the server's startup scopes cannot send a write, and neither can a request rejected at HTTP admission. | Previewing, calling a restricted tool or sending an unauthenticated request could change workspace data. |
| NoAttemptBeforeSend | An unsent write has attempted and mayHaveCommitted both false, including after a resolver, validation, serialization or pre-dispatch abort failure. | The operator could waste time reconciling a write that never began. |
| ConfirmedEffectReported | A delivered completion requires a dispatched write and a committed effect. Each acknowledged completion is delivered without retry advice. | A caller can lose the target ID and repeat an already completed operation. |
| AmbiguousNeverRetryable | Undocumented 202, 408, 429 and a raw create with a rounded fractional ID deliver ambiguous receipts. The invalid created ID is absent. Ambiguous outcomes never advise a retry. | Replaying the request can apply a change twice. |
| DefiniteRejectionReported | A definite HTTP 400 rejection, including an oversized body, delivers a failed, attempted receipt with mayHaveCommitted and retryable both false. | Misclassifying a rejection leaves callers reconciling a write the server refused. |
| CompletedPrefixPreserved | A stopped batch retains earlier completed receipts and leaves each unstarted later item planned. | A caller can repeat finished work or miss outstanding items. |
| NoDispatchAfterDisconnect | After the server observes the caller's disconnect or cancellation, that call dispatches no write. | A caller that abandoned a request can still change workspace data without learning the outcome. |
| ConnectedResultReachesWire | The response written to a connected caller is the result `invokeTool` returned, receipts included. Nothing is written for a disconnected caller or from another call. | A transport replacement such as a 413 after dispatch can discard a completed or ambiguous receipt. |
| OnlyVerifiedPublished | Every binary appearing at the public path has the verified bytes of an accepted release or the original installation. | The next CLI invocation can execute damaged bytes. |
| ExecutableAlwaysPresentOrRecoverable | An installation starting with a valid executable has a valid executable at the public path at every step. | Even a short gap breaks callers starting the CLI at that moment. |
| CleanupNeverDestroysActiveOrLastBackup | Signal and exit cleanup preserve the public target, backups and other transactions' files. | An interruption can destroy the running installation or its recovery copy. |
| ReportedBackupExists | Every named recovery path still holds the verified previous bytes. | Following recovery instructions can lead to a missing or unusable backup. |
| UnsupportedPowerShellStops | PowerShell versions below 7.2 stop at the version check before staging or replacing an executable. | An unsupported runtime can reach the installation steps. |

## Coverage record

**Sync commit for both models and all twelve invariants** `02716f594c08a8399e7afc41ad3a9bb90b4d5be8`. The models and configurations are paired under `verification/tla/`.

The MCP HTTP rows, the HTTP admission scenario, NoDispatchAfterDisconnect and ConnectedResultReachesWire were added after that commit and are recorded under changes since the sync commit.

| Model | Product source | Boundary |
| --- | --- | --- |
| MutationReceipts | `sdk/src/workflows/index.ts`, `sdk/src/resolvers/index.ts` | `bulkUpdateItems` captures options and snapshots bodies before its first await. Both preview resolvers receive `readOnly`. Batch progress, cancellation and per-index failure preserve earlier completions. |
| MutationReceipts | `sdk/src/client/client.ts`, `sdk/src/client/items.ts` | `requestOptions` allowlists overrides including the signal, read-only flag and dispatch callback. Item operations declare accepted statuses and validate create responses. |
| MutationReceipts | `sdk/src/runtime/http.ts`, `sdk/src/runtime/internal/fetcher.ts`, `sdk/src/runtime/errors.ts` | After each interceptor returns, the transport normalizes its method. A read-only write raises `PlakyReadOnlyError`. Any other change from the captured original method raises `PlakyError`. Serialization, validation and the last abort check precede `onBeforeDispatch`. The internal receipt callback and fetch invocation run without an intervening await. The transport records response status and throws `PlakyUnexpectedStatusError` on an undocumented successful write status. |
| MutationReceipts | `sdk/src/runtime/internal/retry-policy.ts` | Declared and effective methods gate retries. The HTTP allowlist is 408, 429, 500, 502, 503 and 504. Negative Retry-After values use fallback backoff. |
| MutationReceipts | `mcp-server/src/server/modes.ts`, `mcp-server/src/server/scopes.ts` | `selectTools` rejects invalid modes and `filterByScopes` gates tool registration. |
| MutationReceipts | `mcp-server/src/tools/curated/mutation-workflow.ts`, `mcp-server/src/tools/curated/execute-workflow.ts` | Preview resolves canonical plan inputs. Explicit execution replays those IDs and bodies. Each bulk index uses the call's attempt recorder. |
| MutationReceipts | `sdk/src/runtime/internal/responses.ts`, `mcp-server/src/tools/raw/create-item.ts`, `scripts/lib/codegen-mcp.mjs` | Generated mutations request receipts on success. Generated create and upload operations set `requireCreatedId`. The SDK validates the original numeric token before returning to MCP. A rounded fractional ID in a 201 item response yields an ambiguous receipt without an item ID. |
| MutationReceipts | `mcp-server/src/runtime/attempts.ts`, `mcp-server/src/server/index.ts`, `mcp-server/src/runtime/compaction.ts` | `createMutationAttempt` marks request-started through the SDK dispatch callback. It classifies an oversized response using its HTTP status. A 4xx other than 408 or 429 is a definite rejection. `respond` attaches the snapshot after compaction when requested. `invokeTool` and `toToolErrorResponse` deliver bounded receipts on validation, transport and post-success failures. Every raw and curated write runs inside `attempt.mutate`, whose dispatch callback throws `PlakyAbortError` once the call's signal is aborted. |
| MutationReceipts | `mcp-server/src/server/http.ts`, `mcp-server/src/server/stdio.ts` | `createPlakyHttpHandler` copies the mode and scopes at creation and builds one server per admitted request through `buildServer`. The route, Host, Origin, authentication and declared body size are checked before `createMcpHandler`, which rejects other media types, unreadable or oversized bodies, invalid JSON and 2025-era requests before it invokes a tool. Each request's bounded body is read to its end before that request dispatches, so `dispatchNodeRequest` replaces a response with 413 only when that request dispatched nothing. `serveRequest` aborts the request signal when the response closes before it ended. `--transport http` requires `PLAKY115_MCP_HTTP_TOKEN` and passes the parsed mode and scopes. |
| MutationReceipts | `mcp-server/src/server/skills.ts`, `mcp-server/src/tools/curated/search-docs.ts` | The skills catalog and the `plaky://docs/*` resources serve bundled text. Neither receives the `PlakyClient`. |
| InstallerReplacement | `cli/scripts/install.sh` | Stage and compare the candidate, copy and compare the existing target, rename in the target directory, then delete the backup. Failure and interrupt paths retain the active executable and its transaction-specific recovery copy. |
| InstallerReplacement | `cli/scripts/install.ps1` | Require PowerShell 7.2 or later. For an existing target, hash its bytes, copy it, compare the backup's SHA-256, then call `[System.IO.File]::Move($staged, $target, $true)`. A failed move preserves the public path. Its catch checks the backup's existence and hash before reporting it. A fresh install uses the two-argument move. |

The runner couples these boundaries to named tests in `sdk/test/`, `mcp-server/test/` and `scripts/test-installers.mjs`. Additional traces exercise overlapping stopped batches, rejected resolver rewrites while the caller changes `dryRun`, an exact int64 create receipt over in-memory MCP, a typed SDK 202 error and its non-retryable MCP receipt, and the shell's reported recovery path.

`mcp-server/test/formal-http.test.mjs` runs seven traces against `startPlakyHttpServer` on loopback with a local fixture upstream in place of Plaky. They cover sixteen admission rejections with zero upstream requests, startup-scope gating that a verified token's scopes and a later change to the caller's array cannot widen, a disconnect during a resolver read, a disconnect during the second write of a three-item batch, a chunked body at and over the limit, a write pipelined ahead of a rejected request and ahead of a second write, identical completed, rejected, ambiguous and stopped-batch receipts in `json`, `sse` and `auto` response modes, and skills and documentation reads. `mcp-server/test/formal-abort.test.mjs` aborts a real attempt after each of 0 to 24 microtasks from the request interceptor and requires that no aborted signal reaches fetch and that a receipt is attempted only when fetch ran. Both files also run in `npm --prefix mcp-server test` and are excluded from the published package.

## Bounds and assumptions

TLC uses one worker, iterative deepening with a ceiling of 100, fixed fingerprint settings and a fresh metadata directory per run. Each reference uses the entire baseline CFG. For each mutant only the named invariant is selected. The run must exhaust the baseline below the depth ceiling.

- **MutationReceipts.** Two calls interleave. The first ranges over SDK preview, raw create, a two-index batch, curated create, transport, curated preview, scope denial and a request rejected at HTTP admission. In its MCP scenarios the caller can disconnect or cancel at any step before the result is returned. A disconnect blocks every later dispatch and leaves nothing on the wire, while a write already in flight can still receive any server reply. The peer stays connected. The peer runs an independent curated create with an acknowledged response on its successful dispatch path. There are two target IDs, two SDK preview resolver calls, an optional representative resolver lookup for other workflows, and one retry opportunity. The caller can flip its preview flag after entry. Declared GET, POST and batch PATCH requests can be intercepted on each attempt. The interceptor can return any of GET, POST, PATCH, PUT or DELETE. Resolver reads also pass the guard. A scope denial stops before interception. A server may commit, reject or have no effect, including a late commit after acknowledgement loss. HTTP 400 represents definite rejection, 503 represents retry-eligible server errors and 501 represents other server errors. The graph separately exercises 408, 429, unexpected 202, timeout, lost acknowledgement, abort and post-success size, compaction or schema failure. A raw create can return a rounded ID or an oversized 400 body. Runtime tests check the complete retry status list, delay parsing, and oversized 400, 408, 429, 499 and 500 receipts.
- **InstallerReplacement.** Two same-platform installers interleave with separate stage and backup names in the target directory. Initial bytes are absent or A, and verified candidates are B and C. Symbolic byte identities represent hash equality. PowerShell 5.1, 7.0 and 7.1 stop at the version gate. Versions 7.2 and 8.0 exercise admission at the minimum and above the minimum major. Target observation, original hash, copy, comparison, promotion, recovery reporting, deletion and interruption have distinct observation points. The shell compares to the target at comparison time. PowerShell compares to the captured original hash, including after a failed overwrite. A concurrent promotion can change the target after a backup was verified.
- **Assumptions.** The model uses trusted checksums, regular files, private transaction paths and same-volume rename semantics. It checks continuous availability for an initially installed executable. The runtime traces use fixture responses and the repository's internal dispatch callbacks. Arbitrary callback side effects, third-party retries, unbounded batches, crashes inside filesystem primitives, external file edits, network filesystems, power-loss durability and liveness are outside these bounds. Full canonical plan payloads and every generated tool are outside the model. Representative real handlers exercise their delivery paths.
- **MCP delivery.** A disconnect is the server's observation of one: the response `close` event on HTTP, or `notifications/cancelled` or a transport close on stdio. On both transports `@modelcontextprotocol/server` 2.4.0 sends no response for a request whose signal was aborted, so a caller that cancels or disconnects never receives the receipts and must treat a write it abandoned as ambiguous. The HTTP traces observe upstream requests and wire responses. The receipt classification of a dropped call rests on the `invokeTool` traces. Each HTTP connection is assumed to carry one request at a time. That bound was set after the pipelining counterexample under open findings was found, and the gate is green only inside it. Tool gating uses the server's startup scopes, and `AuthInfo.scopes` from a `tokenVerifier` is not consulted. Token verification, TLS, proxies, `subscriptions/listen` streams and the rejected 2025-era transport are outside the model.

## Changes at the sync commit

At `02716f5`, both models and all twelve invariants are synced to the linear release-candidate commit covering all 35 operations, pre-dispatch interceptor method rejection in both directions, `sensitiveOutput` GET decode-error redaction, bulk PATCH-to-GET preflight failure, raw MCP rounded-ID and oversized-400 classifications, and PowerShell 7.2 version guards, with unchanged bounds.

## Changes since the sync commit

The tree diff from `02716f5` over the covered paths contains only `06d959c`: the new `mcp-server/src/server/http.ts` and `skills.ts`, HTTP exports and `attachPlakySkills` in `index.ts`, and `--transport http` in `stdio.ts`. The installer sources and the SDK are unchanged, so InstallerReplacement and its five invariants are in sync.

MutationReceipts no longer described the code, because a new path reaches the guarded dispatch and delivery state. It gained three steps and kept every earlier bound and control.

| Model step | Source | Negative control |
| --- | --- | --- |
| `HttpAdmission` sends the `httpRejected` scenario to the denied state. | `createPlakyHttpHandler` and `dispatchNodeRequest` in `mcp-server/src/server/http.ts`, and `createMcpHandler` in `@modelcontextprotocol/server` 2.4.0. | Admitting the rejected request violates DryRunAndDeniedZeroWrites. |
| `ClientDisconnect` clears `connected`, and `OnBeforeDispatchAndFetch` requires it. | `serveRequest` in `mcp-server/src/server/http.ts`, `Protocol._onclose` in the MCP package, `onBeforeDispatch` in `mcp-server/src/runtime/attempts.ts` and the abort check before it in `sdk/src/runtime/http.ts`. | Dispatching without the connection check violates NoDispatchAfterDisconnect. The abort trace covers the two checks and the HTTP disconnect traces cover the `close` wiring. |
| `ProtocolSend` copies the delivered result to `wire` for a connected call when the call finishes. | `Protocol._onrequest` in the MCP package, and `dispatchNodeRequest` and `sendResponse` in `mcp-server/src/server/http.ts`. | Emptying the wire after a dispatch violates ConnectedResultReachesWire. |

DryRunAndDeniedZeroWrites changed from "a preview or a read-scope call sends no write" to also cover a request rejected at HTTP admission. The other six earlier invariants are unchanged. The graph grew from 632680 generated and 11988 distinct states to 1289988 and 22014. The runner test allows the full verifier 300 seconds instead of 180.

## Open findings

| Finding | Evidence | State |
| --- | --- | --- |
| A write pipelined on one HTTP/1.1 connection behind a request answered with `connection: close` is dispatched and can complete. Its queued response is never written and its signal is never aborted, because `serveRequest` aborts only on the response `close` event and a queued response has no socket. This breaks ConnectedResultReachesWire. | A chunked request over the body limit followed by a valid `plaky_create_item` call yields one 413, one completed upstream POST and no receipt. | Reported against `06d959c`. Pipelining is outside the model's one-request-per-connection bound until the listener stops serving a later request while an earlier response on the same socket can still close it. |
| A `tokenVerifier` that returns narrower `AuthInfo.scopes` than the startup scopes does not narrow the tools. | A verified token carrying only `read` completes `plaky_create_item` on a server started with `read` and `write`. | Reported as a design gap. The property and the traces speak of startup scopes only. |

## Earlier findings

All three findings recorded against `2d69777` were resolved in product code and verified green at `d8be42f`.

| Earlier finding | Product change | Evidence at sync |
| --- | --- | --- |
| Preview resolver GETs could be rewritten into POSTs. | `3361b82` captures dry-run authorization and checks the effective method before fetch. | Rewritten resolver raises `PlakyReadOnlyError` with zero write dispatches. An ordinary preview still returns planned receipts after the caller flips its option. |
| A successful raw create could omit the completed receipt. | `4fa30d3` adds generated success receipts. `418d525` binds tracking to the dispatch boundary and preserves receipt delivery through the per-call context. | HTTP 201 delivers the exact created ID in the completed receipt. Pre-fetch serialization leaves a failed, unattempted receipt. HTTP 202 after dispatch delivers an ambiguous, non-retryable outcome. |
| Windows replacement could move the old executable aside before publishing the new one. | `26136f2` replaces that primitive with verified backup copy and same-volume overwrite under the PowerShell version gate then in effect. | Both installer platforms pass the full graph. The historical error-1177 control breaks continuous availability with the stage and backup still present. Native Windows execution was unverified at sync. |

## Maintaining these checks

When covered code changes outside this check, use `/maintain-formal-verification-skill`. Record the unchanged result, inspect the intervening product commits, and distinguish a stale modeled transition from a reachable product bug. For an authorized scratch proof, start with clean product paths. Temporarily remove the SDK `method !== originalMethod` guard in `sdk/src/runtime/http.ts`. Run the full verifier, confirm exit 1 and the interceptor and bulk preflight failures, then restore the original bytes. Finish by rerunning both package commands and checking the product diff.

For the HTTP traces, apply one break at a time and confirm `npm run verify:formal -- --traces` exits 1 on the named trace. In `mcp-server/src/server/http.ts`, return `undefined` in place of the final 401 in `authenticator` (admission), pass `opts.scopes` to `serverOptions` without copying (scope gating), remove the response `close` handler in `serveRequest` (both disconnect traces time out), or call `onOverflow()` when the body ends in `boundedBody` (body limit). In `mcp-server/src/server/index.ts`, return empty `receipts` from `withAttemptDetails` (response modes), or start a `client.spaces.list` call in `buildServer` (skills and documentation). The dispatch guard is two redundant checks, so remove both the `signal.aborted` check in `onBeforeDispatch` in `mcp-server/src/runtime/attempts.ts` and the `deadline.signal.aborted` check before `onBeforeDispatch` in `sdk/src/runtime/http.ts`. The abort trace then fails. Removing either one alone leaves it passing.
