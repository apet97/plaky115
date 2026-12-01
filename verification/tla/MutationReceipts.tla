-------------------------- MODULE MutationReceipts --------------------------
EXTENDS Naturals
CONSTANT Scenarios
VARIABLE calls

Indices == 1..2
Ids == <<"100", "101">>
Receipt(k, status) ==
    [index |-> k-1, targetId |-> Ids[k], status |-> status,
     attempted |-> status \notin {"absent","planned"}, mayHaveCommitted |-> status \in {"ambiguous","request-started"}]
Empty == [Receipt(1,"absent") EXCEPT !.targetId = ""]
CallReceipt(c,k,status) ==
    IF c.kind = "raw" /\ status # "completed" THEN [Receipt(k,status) EXCEPT !.targetId = ""]
    ELSE Receipt(k,status)
Receipts(c) == {c.receipts[k] : k \in Indices}
Fresh(kind) ==
    [kind |-> kind, mode |-> CASE kind = "raw" -> "generated"
                                 [] kind \in {"transport", "sdkPreview"} -> "sdk"
                                 [] OTHER -> "curated",
     scope |-> IF kind = "denied" THEN "read" ELSE "write",
     dryRun |-> kind \in {"preview", "sdkPreview"}, callerDryRun |-> kind \in {"preview", "sdkPreview"}, cancelled |-> FALSE,
     pc |-> CASE kind = "httpRejected" -> "httpAdmission" [] kind = "sharedConnection" -> "connectionClaim"
                 [] OTHER -> "invokeTool", phase |-> "preflight", index |-> 1, stopAfter |-> 2,
     declared |-> "GET", effective |-> "GET", retries |-> 0, resolverWrites |-> 0, resolverCalls |-> 0,
     resolverFailed |-> FALSE, fault |-> "none", attempted |-> FALSE,
     mayHaveCommitted |-> FALSE, outcome |-> "pending", retryable |-> FALSE,
     writes |-> [k \in Indices |-> [targetId |-> Ids[k], dispatchCount |-> 0,
                                   remoteEffect |-> "none", localKnowledge |-> "unsent"]],
     receipts |-> <<Empty, Empty>>, delivered |-> <<Empty, Empty>>,
     connected |-> TRUE, lateDispatch |-> FALSE, wire |-> <<Empty, Empty>>, pipelined |-> FALSE, severed |-> FALSE]
Init == \E kind \in Scenarios : calls = <<Fresh(kind), Fresh("peer")>>
\* @modelcontextprotocol/server@2.4.0 Protocol._onrequest sends the handler result in the microtask after the
\* handler settles, unless its abort signal fired. mcp-server/src/server/http.ts dispatchNodeRequest returns that
\* response unless the bounded body overflowed, and createMcpHandler reads the body to its end before dispatch.
\* startPlakyHttpServer close() and drain() leave a request in flight untouched until it settles or the grace
\* period ends, and end its connection behind its response. A response whose connection the server ended before
\* writing it never reaches the caller.
\* SDK kinds return to their caller without a protocol layer.
ProtocolSend(c) ==
    IF c.pc = "done" /\ c.kind \notin {"transport","sdkPreview"} /\ ~c.severed
    THEN [c EXCEPT !.wire = IF c.connected THEN c.delivered ELSE <<Empty,Empty>>] ELSE c
SetCall(i, c) == calls' = [calls EXCEPT ![i] = ProtocolSend(c)]
Count(c) == IF c.kind = "bulk" THEN 2 ELSE 1
Last(c) == c.index = Count(c)
Batch == {"bulk", "sdkPreview"}
CanRetry(c) == c.declared = "GET" /\ c.effective = "GET" /\ c.retries = 0

ChangeCallerOptions(i,c) ==
    /\ c.kind = "sdkPreview" /\ c.callerDryRun /\ c.pc # "done"
    /\ SetCall(i,[c EXCEPT !.callerDryRun = FALSE])

\* mcp-server/src/server/http.ts createPlakyHttpHandler.fetch and dispatchNodeRequest: route, Host, Origin,
\* authentication and the declared or streamed body size are checked before createMcpHandler builds a server.
\* A request that declares a body over the limit is handed to the handler without that body, so its Host, Origin
\* and authentication are judged and nothing of it can be parsed or dispatched. Its answer is 413 whatever the
\* handler returned. An admitted request refused with any status from 400 while its body is still arriving (413, or
\* 415 and 405 from the handler) leaves the response open while discardRequestBody drops the rest of the body, and
\* serveRequest then closes the connection. That moves the moment the connection ends, not what was dispatched: a
\* request is read to its end before it dispatches. A tokenVerifier is awaited only while its request is live
\* (whileLive), so an abort answers 401 and whatever the verifier does later admits nothing.
\* @modelcontextprotocol/server@2.4.0 createMcpHandler handle() rejects the media type, an unreadable or
\* oversized body, invalid JSON and a 2025-era request before invoke(). An admitted request continues at InvokeTool.
\* The body bound is maxRequestBodySize, which mcp-server/src/server/stdio.ts sets from --max-body-bytes.
HttpAdmission(i,c) ==
    /\ c.pc = "httpAdmission"
    /\ SetCall(i, [c EXCEPT !.pc = IF c.kind = "httpRejected" THEN "denied" ELSE "invokeTool"])

\* mcp-server/src/server/http.ts startPlakyHttpServer: the "request" and "checkExpectation" listeners call claim(),
\* which records the exchange as the last one started on its connection and reports whether an earlier response
\* on that connection is still owed. A request that arrives while one is owed is refused with 400, or 417 for an
\* unsupported Expect, and "connection: close" before the route, Host, authentication and dispatch. A request
\* that follows the earlier response is keep-alive reuse and continues at HttpAdmission. A refusal that stays open
\* while its request body is discarded is still owed, so a request parsed behind that body is refused the same
\* way. refuse() answers the first such request on a connection only and detaches node:http's parser, so the bytes
\* behind it are read and dropped and no later request on that connection is emitted. The sharedConnection scenario
\* arrives on the peer's connection.
ConnectionClaim(i,c) ==
    /\ c.pc = "connectionClaim"
    /\ LET owed == calls[3-i].pc # "done" IN
       SetCall(i, [c EXCEPT !.pipelined = owed, !.pc = IF owed THEN "refused" ELSE "httpAdmission"])

\* The refusal is an ordinary ServerResponse, which node:http queues behind the response that owns the socket. The
\* "clientError" listener, and drain() in a shutdown, mark a connection with an owed response as faulted and end it
\* from that response's "close" event instead of ending it at once. Each ends the connection only after the owed
\* response closed. Ending it earlier severs that response. endConnection ends a connection after a last response,
\* on a timeout, behind bytes that are no request and in a shutdown. When its served request was admitted, this side
\* ends behind the responses and what still arrives is dropped, because a socket closed while it receives is reset
\* and the reset discards what its caller has not read. The model ends at the write, so that loss lies behind `wire`
\* and the traces cover it. An error in a served request that is still arriving ends the connection, with a 400
\* unless that request has its answer already, the state of a discarded body. A request is read to its end before it
\* dispatches, so no response in that state carries a receipt. When the caller's side ended inside a message the
\* listener ends the socket, which is ClientDisconnect.
CloseAfterOwedResponse(i,c) ==
    /\ c.pc = "refused" /\ calls[3-i].pc = "done"
    /\ LET earlier == calls[3-i] IN
       calls' = [calls EXCEPT ![i] = [c EXCEPT !.pc = "denied"],
                               ![3-i] = [earlier EXCEPT !.severed = earlier.severed \/ earlier.pc # "done"]]

\* mcp-server/src/server/http.ts serveRequest: a response "close" before the response ended aborts the request
\* signal. PerRequestHTTPServerTransport.close() runs Protocol._onclose(), which aborts the handler's
\* mcpReq.signal. Stdio reaches the same Protocol abort through notifications/cancelled or a transport close.
\* Two server-side events are the same step: drain() at the end of MCP_HTTP_SHUTDOWN_GRACE_MS closes the handler
\* and every connection, and node:http destroys a connection that carries a pipelined CONNECT. So is the end of the
\* caller's side: between messages node:http ends the socket, and inside a message the "clientError" listener does.
McpKinds == {"bulk","curated","raw","preview","denied","httpRejected","sharedConnection"}
ClientDisconnect(i,c) ==
    /\ c.kind \in McpKinds /\ c.connected /\ c.pc # "done"
    /\ SetCall(i, [c EXCEPT !.connected = FALSE])

InvokeTool(i,c) ==
    /\ c.pc = "invokeTool"
    /\ SetCall(i, [c EXCEPT !.pc = CASE c.scope = "read" -> "denied"
                    [] c.kind = "transport" -> "intercept"
                    [] c.mode = "generated" -> "mutate" [] OTHER -> "resolve",
                    !.declared = IF c.kind = "raw" THEN "POST" ELSE @])

ResolveSpaceAndBoard(i,c) ==
    /\ c.pc = "resolve"
    /\ \E pc \in (IF c.kind = "sdkPreview" THEN {"resolverIntercept"} ELSE {"resolveResult","resolverIntercept"}) :
        SetCall(i, [c EXCEPT !.pc = pc])

Methods == {"GET","POST","PATCH","PUT","DELETE"}
MethodAllowed(declared, effective) == effective = declared

ResolverInterceptor(i,c) ==
    /\ c.pc = "resolverIntercept"
    /\ \E m \in Methods :
        IF MethodAllowed("GET", m)
        THEN SetCall(i,[c EXCEPT !.pc = "resolverFetch", !.effective = m])
        ELSE SetCall(i,[c EXCEPT !.pc = IF c.kind = "sdkPreview" THEN "resolverThrow" ELSE "error",
                       !.resolverFailed = TRUE, !.fault = IF c.kind = "sdkPreview" THEN "readOnly" ELSE "methodChange"])
ResolverFetch(i,c) ==
    /\ c.pc = "resolverFetch"
    /\ SetCall(i, [c EXCEPT !.resolverCalls = IF c.kind = "sdkPreview" THEN @+1 ELSE @, !.resolverWrites = IF c.effective # "GET" THEN @+1 ELSE @,
                   !.pc = "resolveResult"])
ResolveResult(i,c) ==
    /\ c.pc = "resolveResult"
    /\ \/ /\ c.kind \notin {"peer","sdkPreview"}
          /\ \E f \in {"503","429","408","missing"} : SetCall(i, [c EXCEPT !.pc = "error", !.fault = f,
                         !.resolverFailed = TRUE])
       \/ /\ c.kind = "sdkPreview"
          /\ \/ SetCall(i, [c EXCEPT !.pc = "resolverThrow", !.resolverFailed = TRUE])
             \/ /\ c.resolverCalls = 1
                /\ SetCall(i, [c EXCEPT !.pc = "resolverIntercept"])
             \/ /\ c.resolverCalls = 2
                /\ SetCall(i, [c EXCEPT !.pc = IF c.dryRun THEN "preview" ELSE "nextItem", !.declared = "PATCH",
                             !.receipts = [k \in Indices |-> Receipt(k,"planned")]])
       \/ /\ c.kind # "sdkPreview"
          /\ SetCall(i, [c EXCEPT !.pc = CASE c.dryRun -> "preview"
                     [] c.kind = "bulk" -> "nextItem" [] OTHER -> "mutate",
                     !.declared = IF c.kind = "bulk" THEN "PATCH" ELSE "POST",
                     !.receipts = IF c.kind \in Batch
                                  THEN [k \in Indices |-> Receipt(k,"planned")] ELSE @])

PrepareWrite(i,c) ==
    /\ c.pc \in {"nextItem","mutate"}
    /\ SetCall(i, [c EXCEPT !.pc = "intercept", !.phase = "preflight"])
\* A failure before the send includes a generated tool's input schema refusing a request body: an incomplete one,
\* or an ID array or stored file name the operation metadata names (mcp-server/src/runtime/ids.ts int64IdArrays,
\* mcp-server/src/runtime/upload.ts uploadFileName; an array reports at most eight bad elements through boundedArray
\* in mcp-server/src/runtime/bounded-array.ts), or a JSON body or curated input the server could not send as
\* its caller wrote it: an integer outside the safe range or an own "__proto__" key
\* (mcp-server/src/runtime/exact-json.ts refuseInexactJson, through exactJson and workflowSchema). It also
\* includes the SDK refusing a request it cannot send as written: sdk/src/runtime/internal/request-builders.ts
\* stringifyJsonBody, called by serializeBody and by snapshotJson in sdk/src/workflows/mutation-plans.ts, which
\* jsonBody (in every normalize*Plan and in reactions.replace) and snapshotBody use to take the one frozen copy that
\* is judged and sent, a raw JSON number or string included, the binary-data, no-JSON-form
\* and unpaired-surrogate checks in buildUrl, serializeBody and pathSegment, assertIdempotencyKey, fieldValueBody in
\* sdk/src/client/items.ts and normalizeOverrideSubscriptionsPlan. Each runs before the request interceptor and
\* onBeforeDispatch. assertDispatchableHeaders in sdk/src/runtime/http.ts runs after the interceptor, whose headers
\* it reads, and before onBeforeDispatch.
FailedBeforeSend(c) ==
    [c EXCEPT !.pc = "error", !.phase = "preflight", !.stopAfter = c.index,
                   !.writes[c.index].localKnowledge = "failed",
                   !.receipts[c.index] = [CallReceipt(c,c.index,"failed") EXCEPT !.attempted = FALSE]]
PreDispatchFailure(i,c) ==
    /\ c.pc \in {"intercept","fetch"} /\ c.kind \in {"bulk","curated","raw","sharedConnection"}
    /\ SetCall(i, FailedBeforeSend(c))
StopBeforeNextWrite(i,c) ==
    /\ c.pc = "nextItem"
    /\ SetCall(i, [c EXCEPT !.pc = "error", !.cancelled = TRUE, !.stopAfter = c.index-1])
RequestInterceptor(i,c) ==
    /\ c.pc = "intercept"
    /\ \E m \in Methods :
        IF MethodAllowed(c.declared, m)
        THEN SetCall(i, [c EXCEPT !.effective = m, !.pc = "fetch"])
        ELSE IF c.kind = "transport"
             THEN SetCall(i, [c EXCEPT !.pc = "transportReturn", !.fault = "methodChange", !.phase = "preflight"])
             ELSE SetCall(i, [FailedBeforeSend(c) EXCEPT !.fault = "methodChange"])
\* mcp-server/src/runtime/attempts.ts onBeforeDispatch throws PlakyAbortError when the call's signal is aborted.
\* sdk/src/runtime/http.ts checks the deadline signal, calls onBeforeDispatch and invokes fetch without an await.
OnBeforeDispatchAndFetch(i,c) ==
    /\ c.pc = "fetch" /\ c.connected
    /\ SetCall(i, [c EXCEPT !.pc = "inFlight", !.phase = "request",
                   !.lateDispatch = @ \/ (~c.connected /\ c.effective # "GET"),
                   !.receipts[c.index] = IF c.kind = "transport" THEN @ ELSE CallReceipt(c,c.index,"request-started"),
                   !.writes[c.index].dispatchCount = IF c.effective = "GET" THEN @ ELSE @+1])
RemoteEffect(i,c) ==
    /\ c.pc = "inFlight"
    /\ \E effect \in (CASE c.effective = "GET" -> {"none"} [] c.kind = "peer" -> {"committed"}
                       [] OTHER -> {"none","committed","rejected"}) :
        SetCall(i, [c EXCEPT !.writes[c.index].remoteEffect = effect, !.pc = "awaitResponse"])
RemoteReply(i,c) ==
    /\ c.pc = "awaitResponse"
    /\ \E f \in (IF c.kind = "peer" THEN {"ok"} ELSE {"ok","202","400","408","429","503","501","timeout","lostAck","abort"}
                   \cup (IF c.kind = "raw" THEN {"roundedId","oversized400"} ELSE {})) :
        /\ c.effective = "GET" \/ CASE f \in {"ok","roundedId"} -> c.writes[c.index].remoteEffect = "committed"
                                     [] f \in {"400","oversized400"} -> c.writes[c.index].remoteEffect = "rejected"
                                     [] OTHER -> TRUE
        /\ SetCall(i, [c EXCEPT !.fault = f, !.pc = "retryPolicy", !.cancelled = f = "abort",
                       !.phase = IF f \in {"ok","roundedId","oversized400","202","400","408","429","503","501"} THEN "response" ELSE "request"])
LateCommit(i,c) ==
    /\ c.writes[c.index].localKnowledge = "ambiguous" /\ c.writes[c.index].remoteEffect = "none"
    /\ SetCall(i, [c EXCEPT !.writes[c.index].remoteEffect = "committed"])
RetryPolicy(i,c) ==
    /\ c.pc = "retryPolicy"
    /\ IF c.fault \in {"408","429","503","timeout","lostAck"} /\ CanRetry(c)
       THEN SetCall(i, [c EXCEPT !.retries = @+1, !.pc = "intercept"])
       ELSE SetCall(i, [c EXCEPT !.pc = IF c.kind = "transport" THEN "transportReturn" ELSE "record"])
RecordReceipt(i,c) ==
    /\ c.pc = "record"
    /\ LET status == CASE c.fault = "ok" -> "completed"
                         [] c.fault \in {"400","oversized400"} -> "failed" [] OTHER -> "ambiguous"
       IN SetCall(i, [c EXCEPT !.receipts[c.index] = CallReceipt(c,c.index,status),
                      !.writes[c.index].localKnowledge = IF status = "completed" THEN "confirmed" ELSE status,
                      !.pc = IF status # "completed" THEN "error"
                              ELSE IF c.kind = "bulk" THEN "progress" ELSE "respond",
                      !.stopAfter = IF status = "completed" THEN @ ELSE c.index,
                      !.phase = IF status = "completed" THEN "completed" ELSE "response"])
ReportBulkProgress(i,c) ==
    /\ c.pc = "progress"
    /\ \/ SetCall(i, [c EXCEPT !.pc = IF Last(c) THEN "respond" ELSE "nextItem",
                      !.index = IF Last(c) THEN @ ELSE @+1])
       \/ /\ c.kind = "bulk"
          /\ SetCall(i, [c EXCEPT !.pc = "error", !.stopAfter = c.index])
\* mcp-server/src/server/index.ts respond: compaction with or without the bounded raw payload a generated tool
\* requests through includeRaw, then the receipt snapshot, redaction and the response size limit. invokeTool
\* validates the output schema after it. Each can fail after the write completed.
Respond(i,c) ==
    /\ c.pc = "respond"
    /\ \/ SetCall(i, [c EXCEPT !.pc = "done", !.outcome = "success",
                      !.delivered = c.receipts])
       \/ /\ c.kind # "peer"
          /\ \E f \in {"responseSize","compaction","outputValidation"} :
              SetCall(i, [c EXCEPT !.fault = f, !.pc = "error"])
Attempted(c) == \E r \in Receipts(c) : r.attempted
MayHaveCommitted(c) == \E r \in Receipts(c) : r.mayHaveCommitted
ToToolErrorResponse(i,c) ==
    /\ c.pc = "error"
    /\ SetCall(i, [c EXCEPT !.outcome = "error", !.pc = "done", !.delivered = c.receipts,
                   !.attempted = Attempted(c), !.retryable = c.resolverFailed /\ c.fault \in {"503","429","408"} /\ ~Attempted(c),
                   !.mayHaveCommitted = MayHaveCommitted(c),
                   !.phase = IF c.resolverFailed THEN "preflight" ELSE c.phase])
ReturnResult(i,c) ==
    /\ c.pc \in {"denied","preview","transportReturn","resolverThrow"}
    /\ SetCall(i, [c EXCEPT !.pc = "done",
                   !.outcome = IF c.pc \in {"denied","resolverThrow"} \/ (c.pc = "transportReturn" /\ c.fault # "ok")
                               THEN "error" ELSE "success", !.delivered = c.receipts,
                   !.phase = IF c.pc = "denied" THEN "failed" ELSE @])

Step(i) == LET c == calls[i] IN
    HttpAdmission(i,c) \/ ConnectionClaim(i,c) \/ CloseAfterOwedResponse(i,c) \/ ClientDisconnect(i,c) \/ ChangeCallerOptions(i,c) \/ InvokeTool(i,c) \/ ResolveSpaceAndBoard(i,c) \/ ResolverInterceptor(i,c) \/ ResolverFetch(i,c) \/ ResolveResult(i,c)
    \/ PrepareWrite(i,c) \/ PreDispatchFailure(i,c) \/ StopBeforeNextWrite(i,c) \/ RequestInterceptor(i,c) \/ OnBeforeDispatchAndFetch(i,c)
    \/ RemoteEffect(i,c) \/ RemoteReply(i,c) \/ LateCommit(i,c) \/ RetryPolicy(i,c) \/ RecordReceipt(i,c) \/ ReportBulkProgress(i,c)
    \/ Respond(i,c) \/ ToToolErrorResponse(i,c) \/ ReturnResult(i,c)
Next == (\E i \in 1..2 : Step(i)) \/ ((\A i \in 1..2 : calls[i].pc = "done") /\ UNCHANGED calls)

SingleWriteDispatch == \A c \in {calls[1],calls[2]} :
    /\ \A k \in Indices : c.writes[k].dispatchCount \in 0..1
    /\ c.resolverWrites = 0
    /\ (c.pc = "inFlight" => c.effective = c.declared)
DryRunAndDeniedZeroWrites == \A c \in {calls[1],calls[2]} : c.kind \in {"preview","sdkPreview","httpRejected"} \/ c.scope = "read" \/ c.pipelined =>
    c.resolverWrites = 0 /\ (\A k \in Indices : c.writes[k].dispatchCount = 0)
NoAttemptBeforeSend == \A c \in {calls[1],calls[2]} :
    /\ (\A k \in Indices : c.writes[k].dispatchCount = 0 =>
         ~c.receipts[k].attempted /\ ~c.receipts[k].mayHaveCommitted)
    /\ (c.pc = "done" /\ (\A k \in Indices : c.writes[k].dispatchCount = 0) =>
         ~c.attempted /\ ~c.mayHaveCommitted)
ConfirmedEffectReported == \A c \in {calls[1],calls[2]}, k \in Indices :
    /\ (c.outcome # "pending" /\ c.writes[k].localKnowledge = "confirmed" =>
        c.delivered[k] = Receipt(k,"completed") /\ ~c.retryable)
    /\ (c.delivered[k].status = "completed" =>
        c.writes[k].dispatchCount = 1 /\ c.writes[k].remoteEffect = "committed")
AmbiguousNeverRetryable == \A c \in {calls[1],calls[2]}, k \in Indices :
    /\ (c.writes[k].localKnowledge = "ambiguous" => ~c.retryable)
    /\ (c.pc = "done" /\ k = c.index /\ c.kind # "transport" /\ c.writes[k].dispatchCount > 0
         /\ c.fault \in {"202","408","429","roundedId"} => c.delivered[k] = CallReceipt(c,k,"ambiguous") /\ ~c.retryable)
    /\ (c.pc = "done" /\ c.fault = "roundedId" => c.delivered[c.index].targetId = "")
DefiniteRejectionReported == \A c \in {calls[1],calls[2]} :
    c.pc = "done" /\ c.kind # "transport" /\ c.fault \in {"400","oversized400"} =>
        c.delivered[c.index] = CallReceipt(c,c.index,"failed") /\ ~c.mayHaveCommitted /\ ~c.retryable
CompletedPrefixPreserved == \A c \in {calls[1],calls[2]}, k \in Indices : c.kind = "bulk" =>
    /\ (c.writes[k].localKnowledge = "confirmed" => c.receipts[k] = Receipt(k,"completed")
        /\ (c.pc = "done" => c.delivered[k] = Receipt(k,"completed")))
    /\ (k > c.stopAfter => c.writes[k].dispatchCount = 0 /\ c.receipts[k] = Receipt(k,"planned")
        /\ (c.pc = "done" => c.delivered[k] = Receipt(k,"planned")))
NoDispatchAfterDisconnect == \A c \in {calls[1],calls[2]} : ~c.lateDispatch
ConnectedResultReachesWire == \A c \in {calls[1],calls[2]}, k \in Indices :
    /\ (c.pc = "done" /\ c.connected /\ c.kind \in McpKinds \cup {"peer"} => c.wire = c.delivered)
    /\ (c.wire[k] # Empty => c.pc = "done" /\ c.connected /\ c.wire[k] = c.delivered[k])
=============================================================================
