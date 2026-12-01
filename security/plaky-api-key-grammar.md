# Plaky API key grammar and redaction

Plaky115 treats an API key as the literal prefix `plk_` followed by one or more
ASCII letters, digits, underscores, or hyphens. The canonical regular
expression is:

```text
plk_[A-Za-z0-9_-]+
```

The shortest matching value has a one-character tail. Matching stops before
any character outside the tail character class. Every matching value is
replaced in full with the sole redaction marker:

```text
[REDACTED_PLAKY_API_KEY]
```

The split-literal corpus in
`test/fixtures/security/plaky-api-key-cases.json` is the compatibility contract
for the TypeScript SDK, Go SDK/CLI, live sweep, and repository scanner. Tests
join its parts only at runtime so the repository never stores a complete
token-shaped fixture.

## The configured key, by exact value

A key that was configured is also replaced by its exact value, because nothing
guarantees that a credential has the shape above. The rule is the same in
`sdk/src/runtime/internal/secrets.ts` and in the `Redactor` of
`cli/internal/plakysdk/errors.go`:

1. The key is trimmed as ECMAScript `String.prototype.trim` does.
2. The trimmed key is ignored when it is shorter than 8 UTF-16 code units,
   when the marker text contains it, or when the pattern already covers all of
   it.
3. Otherwise every occurrence of the key as `JSON.stringify` spells it inside
   the quotes is replaced, where a quote, a backslash and a C0 control
   character are escaped, then every occurrence of the key as written.
4. The pattern runs last. The exact value goes first because the pattern alone
   would stop at the first character outside its class and leave the rest of
   such a key readable.

`test/fixtures/security/plaky-configured-key-cases.json` is the shared corpus
for this rule. Its `description` and `rule` fields state the case format and
the rule, and its parts are joined at run time like those of the pattern
corpus. `cli/internal/plakysdk/errors_test.go` and
`sdk/test/configured-key-corpus.test.mjs` both load it, so the two toolkits
are held to the same expected output for every case.

The two implementations differ in what they hold and in how they treat
structured data, which the corpus does not cover:

- The SDK keeps two sets of configured keys. A request holds the key it
  resolved, including each key a provider returned, from the moment it is
  resolved until the request settles, and every error and request ID that
  request produces is redacted with it. That hold is not counted and is never
  evicted, so no number of other clients or keys in the process can make a
  request's own errors show its key. The cap of 64 applies only to `redact`
  and `redactRecord` called on their own, outside any request: they know the
  64 most recently used keys for the process, least recently used first out,
  and apply longer spellings first. A key released by a settled request
  becomes the most recently used of the 64, and a key a provider returns only
  after its request has settled goes straight to the 64 and is not held.
  (`sdk/test/configured-key.test.mjs`: "a request in flight keeps its own key
  redacted however many other keys the process uses meanwhile", "context-free
  redaction knows the 64 most recently used keys and no request in flight is
  counted against them", "a key a provider returns after its request has
  settled is not held for the life of the process") A Go `Redactor` holds the
  one key of its client.
- A client configured with a string key keeps it inside a provider function:
  `client.options.apiKey` and `client.requestOptions().apiKey` are functions
  that return it, and no property of the client, a resource or either options
  object has the key as its value. Inspecting, logging, serializing, cloning
  or spreading any of them does not show it, also after a string is assigned
  to `client.options.apiKey` later. (`sdk/test/configured-key.test.mjs`: "the
  configured key cannot be read off the client, a resource or an options
  object by inspecting, logging, serializing, cloning or spreading")
- The SDK's `redactRecord` walks parsed JSON instead of its text. Only decoded
  strings and property names are searched, so a key cannot match across JSON
  syntax. A number, and a string that is wholly a canonical decimal integer
  (the form of an ID), is one token: it becomes the marker only when it equals
  a remembered key, and a longer ID that merely contains a digits-only key is
  left intact.
- `redactRecord(value, { keepNames, keepValues })` leaves a property name that
  is exactly in `keepNames`, and a string value that is exactly in
  `keepValues`, as it is. Text that contains a listed word, a listed name used
  as a value, a listed value used as a name, and a number or decimal ID equal
  to a key are still redacted. The lists are for constants the caller writes
  itself and must never hold anything from input or from a response.
  (`sdk/test/configured-key.test.mjs`: "redactRecord leaves a listed constant
  alone only as an exact property name or string value")
- The MCP server passes the words of its own result envelope as those lists
  (`MCP_ENVELOPE_NAMES` and `MCP_ENVELOPE_VALUES` in
  `mcp-server/src/runtime/compaction.ts`): the property names of the error
  envelope, the receipts and every tool output schema, and the receipt
  statuses, phases, error categories, scopes and mutation workflow IDs. A
  configured key that equals one of them, such as `receipts` or `completed`,
  is therefore not replaced in that position, and the outcome of a write stays
  readable. The same word in free text, in the other position, or as an ID is
  redacted. (`mcp-server/test/redaction.test.mjs`: "the outcome of a write
  stays readable when the configured key is a word of the result envelope",
  "only an exact envelope word is exempt: free text, other positions and an ID
  equal to the key are still redacted", "the envelope vocabulary holds every
  property name and enum value the tool output schemas declare")
- The words that the SDK and the MCP server write into a receipt or an error
  themselves are exempt in the same way: an operation ID in `operation`, the
  property name of a target ID, the name of an error class, the property names
  of an API problem and of its violations, and the problem family. A target
  ID's value, a message, a label and an error code the API sent are redacted as
  before. (`sdk/test/configured-key.test.mjs`: "a receipt keeps an operation
  ID, a target-ID name and an error name that equal a configured key, and
  redacts everything else", "an API error keeps its own problem and violation
  names and its family when a key equals one, and redacts every value";
  `mcp-server/test/formal-envelope.test.mjs`)
- The Go client has no such walk. It redacts error text, and the `errorLabel`
  and violation strings after decoding them. A number in the CLI's JSON error
  envelope is never altered; the response body quoted in `message` is text,
  where the same digits are replaced.

The repository scanner walks files directly, does not follow symlinks, and
does not rely on ignore-file behavior. It intentionally scans
`.live-artifacts` because live proof output is security-sensitive.
