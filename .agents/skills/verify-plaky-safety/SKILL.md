---
name: verify-plaky-safety
description: Check write retries, dry runs, mutation receipts, and installer replacement in plaky115 when changing dispatch, workflow authorization, MCP result delivery, backup handling, or interruption recovery.
---

# Verify Plaky mutation and installer safety

From the repository root, use Node 22.12 or later, the installed SDK and MCP dependencies, Java 21, and the TLA+ tools v1.7.4 jar. The verifier checks SHA-256 `936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88` and TLC 2.19. It builds both packages, dispatches to fixtures and exercises the shell installer in temporary directories.

## Run the check

1. Read the coverage record and compare the product paths with the sync commit. Follow any moved code through the resolver, dispatch, receipt publication and installer filesystem boundaries.
2. Set `TLA2TOOLS_JAR` to the pinned jar if it lives outside the default user cache. Run both commands in order.

   ```sh
   export TLA2TOOLS_JAR="${TLA2TOOLS_JAR:-$HOME/.cache/tla2tools/v1.7.4/tla2tools.jar}"
   npm run verify:formal
   npm run verify:formal:test
   ```

3. Check that both commands exit zero, the baselines exhaust all twelve invariants, both control references have the same state counts as their baselines, and each of the 24 control runs produces exit 12, the intended invariant name and a counterexample. Record runtime skips separately. The bulk PATCH-to-GET control runs twice, once per invariant. The named SDK, MCP and shell fixtures must execute. The PowerShell runtime fixture requires `pwsh` 7.2 or later and its source-order check runs on every host.
4. To inspect a counterexample, run `npm run verify:formal -- --models` for baseline traces or `npm run verify:formal -- --mutants` for control traces. Follow the changing call index, dispatch count and receipts, or the public executable, staged bytes and backup of the selected transaction. Replay the corresponding implementation case with `npm run verify:formal -- --traces`. A baseline violation makes the gate fail even when all remaining invariants pass.

## Properties

| Invariant | Property | Harm if broken |
| --- | --- | --- |
| SingleWriteDispatch | Only the declared method reaches fetch. Each write index is dispatched at most once. | A timeout or retryable HTTP status can duplicate a write. |
| DryRunAndDeniedZeroWrites | Every wire request during a preview must be a read, and a caller lacking the tool's scopes cannot send a write. | Previewing or calling a restricted tool could change workspace data. |
| NoAttemptBeforeSend | An unsent write has attempted and mayHaveCommitted both false, including after a resolver, validation, serialization or pre-dispatch abort failure. | The operator could waste time reconciling a write that never began. |
| ConfirmedEffectReported | A delivered completion requires a dispatched write and a committed effect. Each acknowledged completion is delivered without retry advice. | A caller can lose the target ID and repeat an already completed operation. |
| AmbiguousNeverRetryable | Undocumented 202, 408, 429 and a raw create with a rounded fractional ID deliver ambiguous receipts. The invalid created ID is absent. Ambiguous outcomes never advise a retry. | Replaying the request can apply a change twice. |
| DefiniteRejectionReported | A definite HTTP 400 rejection, including an oversized body, delivers a failed, attempted receipt with mayHaveCommitted and retryable both false. | Misclassifying a rejection leaves callers reconciling a write the server refused. |
| CompletedPrefixPreserved | A stopped batch retains earlier completed receipts and leaves each unstarted later item planned. | A caller can repeat finished work or miss outstanding items. |
| OnlyVerifiedPublished | Every binary appearing at the public path has the verified bytes of an accepted release or the original installation. | The next CLI invocation can execute damaged bytes. |
| ExecutableAlwaysPresentOrRecoverable | An installation starting with a valid executable has a valid executable at the public path at every step. | Even a short gap breaks callers starting the CLI at that moment. |
| CleanupNeverDestroysActiveOrLastBackup | Signal and exit cleanup preserve the public target, backups and other transactions' files. | An interruption can destroy the running installation or its recovery copy. |
| ReportedBackupExists | Every named recovery path still holds the verified previous bytes. | Following recovery instructions can lead to a missing or unusable backup. |
| UnsupportedPowerShellStops | PowerShell versions below 7.2 stop at the version check before staging or replacing an executable. | An unsupported runtime can reach the installation steps. |

## Coverage record

**Sync commit for both models and all twelve invariants** `9314cfced9638e030583609ea43c7e7a4f79a4c4`. The models and configurations are paired under `verification/tla/`.

| Model | Product source | Boundary |
| --- | --- | --- |
| MutationReceipts | `sdk/src/workflows/index.ts`, `sdk/src/resolvers/index.ts` | `bulkUpdateItems` captures options and snapshots bodies before its first await. Both preview resolvers receive `readOnly`. Batch progress, cancellation and per-index failure preserve earlier completions. |
| MutationReceipts | `sdk/src/client/client.ts`, `sdk/src/client/items.ts` | `requestOptions` allowlists overrides including the signal, read-only flag and dispatch callback. Item operations declare accepted statuses and validate create responses. |
| MutationReceipts | `sdk/src/runtime/http.ts`, `sdk/src/runtime/internal/fetcher.ts`, `sdk/src/runtime/errors.ts` | After each interceptor returns, the transport normalizes its method. A read-only write raises `PlakyReadOnlyError`. Any other change from the captured original method raises `PlakyError`. Serialization, validation and the last abort check precede `onBeforeDispatch`. The internal receipt callback and fetch invocation run without an intervening await. The transport records response status and throws `PlakyUnexpectedStatusError` on an undocumented successful write status. |
| MutationReceipts | `sdk/src/runtime/internal/retry-policy.ts` | Declared and effective methods gate retries. The HTTP allowlist is 408, 429, 500, 502, 503 and 504. Negative Retry-After values use fallback backoff. |
| MutationReceipts | `mcp-server/src/server/modes.ts`, `mcp-server/src/server/scopes.ts` | `selectTools` rejects invalid modes and `filterByScopes` gates tool registration. |
| MutationReceipts | `mcp-server/src/tools/curated/mutation-workflow.ts`, `mcp-server/src/tools/curated/execute-workflow.ts` | Preview resolves canonical plan inputs. Explicit execution replays those IDs and bodies. Each bulk index uses the call's attempt recorder. |
| MutationReceipts | `sdk/src/runtime/internal/responses.ts`, `mcp-server/src/tools/raw/create-item.ts`, `scripts/lib/codegen-mcp.mjs` | Generated mutations request receipts on success. Generated create and upload operations set `requireCreatedId`. The SDK validates the original numeric token before returning to MCP. A rounded fractional ID in a 201 item response yields an ambiguous receipt without an item ID. |
| MutationReceipts | `mcp-server/src/runtime/attempts.ts`, `mcp-server/src/server/index.ts`, `mcp-server/src/runtime/compaction.ts` | `createMutationAttempt` marks request-started through the SDK dispatch callback. It classifies an oversized response using its HTTP status. A 4xx other than 408 or 429 is a definite rejection. `respond` attaches the snapshot after compaction when requested. `invokeTool` and `toToolErrorResponse` deliver bounded receipts on validation, transport and post-success failures. |
| InstallerReplacement | `cli/scripts/install.sh` | Stage and compare the candidate, copy and compare the existing target, rename in the target directory, then delete the backup. Failure and interrupt paths retain the active executable and its transaction-specific recovery copy. |
| InstallerReplacement | `cli/scripts/install.ps1` | Require PowerShell 7.2 or later. For an existing target, hash its bytes, copy it, compare the backup's SHA-256, then call `[System.IO.File]::Move($staged, $target, $true)`. A failed move preserves the public path. Its catch checks the backup's existence and hash before reporting it. A fresh install uses the two-argument move. |

The runner couples these boundaries to named tests in `sdk/test/`, `mcp-server/test/` and `scripts/test-installers.mjs`. Additional traces exercise overlapping stopped batches, rejected resolver rewrites while the caller changes `dryRun`, an exact int64 create receipt over in-memory MCP, a typed SDK 202 error and its non-retryable MCP receipt, and the shell's reported recovery path.

## Bounds and assumptions

TLC uses one worker, iterative deepening with a ceiling of 100, fixed fingerprint settings and a fresh metadata directory per run. Each reference uses the entire baseline CFG. For each mutant only the named invariant is selected. The run must exhaust the baseline below the depth ceiling.

- **MutationReceipts.** Two calls interleave. The first ranges over SDK preview, raw create, a two-index batch, curated create, transport, curated preview and scope denial. The peer runs an independent curated create with an acknowledged response on its successful dispatch path. There are two target IDs, two SDK preview resolver calls, an optional representative resolver lookup for other workflows, and one retry opportunity. The caller can flip its preview flag after entry. Declared GET, POST and batch PATCH requests can be intercepted on each attempt. The interceptor can return any of GET, POST, PATCH, PUT or DELETE. Resolver reads also pass the guard. A scope denial stops before interception. A server may commit, reject or have no effect, including a late commit after acknowledgement loss. HTTP 400 represents definite rejection, 503 represents retry-eligible server errors and 501 represents other server errors. The graph separately exercises 408, 429, unexpected 202, timeout, lost acknowledgement, abort and post-success size, compaction or schema failure. A raw create can return a rounded ID or an oversized 400 body. Runtime tests check the complete retry status list, delay parsing, and oversized 400, 408, 429, 499 and 500 receipts.
- **InstallerReplacement.** Two same-platform installers interleave with separate stage and backup names in the target directory. Initial bytes are absent or A, and verified candidates are B and C. Symbolic byte identities represent hash equality. PowerShell 5.1, 7.0 and 7.1 stop at the version gate. Versions 7.2 and 8.0 exercise admission at the minimum and above the minimum major. Target observation, original hash, copy, comparison, promotion, recovery reporting, deletion and interruption have distinct observation points. The shell compares to the target at comparison time. PowerShell compares to the captured original hash, including after a failed overwrite. A concurrent promotion can change the target after a backup was verified.
- **Assumptions.** The model uses trusted checksums, regular files, private transaction paths and same-volume rename semantics. It checks continuous availability for an initially installed executable. The runtime traces use fixture responses and the repository's internal dispatch callbacks. Arbitrary callback side effects, third-party retries, unbounded batches, crashes inside filesystem primitives, external file edits, network filesystems, power-loss durability and liveness are outside these bounds. Full canonical plan payloads and every generated tool are outside the model. Representative real handlers exercise their delivery paths.

## Changes at the sync commit

At `9314cfc`, the only touched covered file is `sdk/src/runtime/http.ts`, where `sensitiveOutput` GET decode failures omit `cause` and `requestId` without altering any modeled transition, guard, or error class. Both models remain in sync with the `1478d4d` transition boundaries (pre-dispatch interceptor method rejection in both directions, bulk PATCH-to-GET preflight failure, raw MCP rounded-ID and oversized-400 classifications, and PowerShell 7.2 version guards) with unchanged bounds.

## Earlier findings

All three findings recorded against `2d69777` were resolved in product code and verified green at `d8be42f`.

| Earlier finding | Product change | Evidence at sync |
| --- | --- | --- |
| Preview resolver GETs could be rewritten into POSTs. | `3361b82` captures dry-run authorization and checks the effective method before fetch. | Rewritten resolver raises `PlakyReadOnlyError` with zero write dispatches. An ordinary preview still returns planned receipts after the caller flips its option. |
| A successful raw create could omit the completed receipt. | `4fa30d3` adds generated success receipts. `418d525` binds tracking to the dispatch boundary and preserves receipt delivery through the per-call context. | HTTP 201 delivers the exact created ID in the completed receipt. Pre-fetch serialization leaves a failed, unattempted receipt. HTTP 202 after dispatch delivers an ambiguous, non-retryable outcome. |
| Windows replacement could move the old executable aside before publishing the new one. | `26136f2` replaces that primitive with verified backup copy and same-volume overwrite under the PowerShell version gate then in effect. | Both installer platforms pass the full graph. The historical error-1177 control breaks continuous availability with the stage and backup still present. Native Windows execution was unverified at sync. |

## Maintaining these checks

When covered code changes outside this check, use `/maintain-formal-verification-skill`. Record the unchanged result, inspect the intervening product commits, and distinguish a stale modeled transition from a reachable product bug. For an authorized scratch proof, start with clean product paths. Temporarily remove the SDK `method !== originalMethod` guard in `sdk/src/runtime/http.ts`. Run the full verifier, confirm exit 1 and the interceptor and bulk preflight failures, then restore the original bytes. Finish by rerunning both package commands and checking the product diff.
