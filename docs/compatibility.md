# Compatibility

Plaky115 follows semantic versioning. Additive resources, options, tools, and
commands are compatible changes. Removing or renaming an exported SDK symbol,
CLI command/flag, MCP tool, package export, or changing an established response
shape is breaking.

## Supported toolchain

| Surface | Supported versions |
| --- | --- |
| SDK and MCP | Node.js 22.12.0, 24, and 26 |
| SDK and MCP builds | TypeScript 7.0.2 under Node.js >=22.12 |
| CLI | Go 1.26.11; Linux, macOS, and Windows on amd64/arm64 |
| CLI installers | POSIX `sh`/`bash` (Linux/macOS); PowerShell `7.2+` (`pwsh`, Windows) |
| Generation | Ruby 3.3 and npm 11.16.0 on the release path |
| MCP | Server/client libraries 2.4.0, protocol revision `2026-07-28`, native Zod 4 |
| Formal verification | Java 21 and pinned TLA+ tools `v1.7.4` (TLC 2.19) |

Security fixes target current `main`; no long-term support branch is maintained.
Deprecations remain documented for at least one stable release. CLI `--api-key`
is deprecated: it prints a fixed warning that never contains its value
(`cli/internal/cli/root_test.go`, `cli/internal/cli/json_stderr_test.go`). It
stays in 2.0.0 and will be removed in a later major release; use the
environment or `--api-key-stdin`.

The release review index for exported symbols, commands, tools, package
subpaths, and compatibility bridges is maintained in
[`compatibility-inventory.md`](compatibility-inventory.md). Generated operation
and schema inventories remain generator-owned and are verified mechanically.

Generated raw operation names follow the accepted 35-operation contract.
Resource methods and curated workflows remain hand-written compatibility
surfaces. See `docs/codegen.md` for ownership.
