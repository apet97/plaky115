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

- The SDK remembers up to 64 configured keys for the process, least recently
  used first out, and applies longer spellings first. A Go `Redactor` holds
  the one key of its client.
- The SDK's `redactRecord` walks parsed JSON instead of its text. Only decoded
  strings and property names are searched, so a key cannot match across JSON
  syntax. A number, and a string that is wholly a canonical decimal integer
  (the form of an ID), is one token: it becomes the marker only when it equals
  a remembered key, and a longer ID that merely contains a digits-only key is
  left intact.
- The Go client has no such walk. It redacts error text, and the `errorLabel`
  and violation strings after decoding them. A number in the CLI's JSON error
  envelope is never altered; the response body quoted in `message` is text,
  where the same digits are replaced.

The repository scanner walks files directly, does not follow symlinks, and
does not rely on ignore-file behavior. It intentionally scans
`.live-artifacts` because live proof output is security-sensitive.
