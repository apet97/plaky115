# Plaky115

<div align="center">

**One repository for the Plaky public API — TypeScript SDK, Go CLI, and MCP server.**

[![CI](https://github.com/apet97/plaky115/actions/workflows/ci.yml/badge.svg)](https://github.com/apet97/plaky115/actions/workflows/ci.yml)
[![GitHub release](https://img.shields.io/github/v/release/apet97/plaky115?display_name=tag&sort=semver)](https://github.com/apet97/plaky115/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

[![SDK on npm](https://img.shields.io/npm/v/plaky115?label=SDK)](https://www.npmjs.com/package/plaky115)
[![MCP on npm](https://img.shields.io/npm/v/plaky115-mcp?label=MCP)](https://www.npmjs.com/package/plaky115-mcp)
[![Node.js >=22.12](https://img.shields.io/badge/node-%3E%3D22.12-339933?logo=node.js&logoColor=white)](sdk/package.json)
[![Go 1.26](https://img.shields.io/badge/go-1.26-00ADD8?logo=go&logoColor=white)](cli/go.mod)

[SDK guide](sdk/README.md) · [CLI guide](cli/README.md) · [MCP guide](mcp-server/README.md) · [Documentation](#documentation) · [Security](SECURITY.md)

</div>

> [!IMPORTANT]
> Plaky115 is unofficial and independent. It is not affiliated with, endorsed by,
> or sponsored by Plaky or CAKE.com. “Plaky” and “CAKE.com” are trademarks of
> their respective owners.

| Surface | Package | Best for |
| --- | --- | --- |
| TypeScript SDK | [`plaky115`](sdk/README.md) | Typed applications, scripts, pagination, and workflows |
| Go CLI | [`plaky115`](cli/README.md) | Shell automation, exports, diagnostics, and exact raw commands |
| MCP server | [`plaky115-mcp`](mcp-server/README.md) | Claude, Cursor, and other MCP clients with safe defaults |

## Contents

- [Quick start](#quick-start)
- [What ships](#what-ships)
- [Configuration](#configuration)
- [Surface map](#surface-map)
- [Documentation](#documentation)
- [Development](#development)
- [Live smoke](#live-smoke)
- [Security and support](#security-and-support)
- [License](#license)

## Quick start

### TypeScript SDK

```bash
npm install plaky115
```

```ts
import { PlakyClient } from "plaky115";

const plaky = new PlakyClient({
  apiKey: process.env.PLAKY115_API_KEY!,
});

for await (const space of plaky.spaces.iterate({ pageSize: 100 })) {
  console.log(space.id, space.title);
}
```

See the [SDK guide](sdk/README.md) for resources, pagination, errors, retries,
uploads, typed IDs, interceptors, and workflow helpers.

### Go CLI

macOS or Linux:

```bash
version=v2.0.0
curl -fsSLo install-plaky115.sh "https://raw.githubusercontent.com/apet97/plaky115/${version}/cli/scripts/install.sh"
less install-plaky115.sh
PLAKY115_VERSION="$version" bash install-plaky115.sh
rm install-plaky115.sh
```

<details>
<summary>Windows with PowerShell 7.2+ (<code>pwsh</code>)</summary>

```powershell
$version = "v2.0.0"
Invoke-WebRequest "https://raw.githubusercontent.com/apet97/plaky115/$version/cli/scripts/install.ps1" -OutFile install-plaky115.ps1
Get-Content install-plaky115.ps1
$env:PLAKY115_VERSION = $version
./install-plaky115.ps1
Remove-Item install-plaky115.ps1
```

</details>

```bash
export PLAKY115_API_KEY=...
plaky115 doctor --check
plaky115 workspace-map
plaky115 find --type item --space-id 123 --board-id 456 --query "invoice"
plaky115 commands
```

See the [CLI guide](cli/README.md) for curated workflows, file uploads, CSV
exports, dry runs, the command list as JSON, the agent skill, and all 35 raw
commands.

### MCP server

```bash
npx --yes plaky115-mcp --help
```

```json
{
  "mcpServers": {
    "plaky115": {
      "command": "npx",
      "args": ["--yes", "plaky115-mcp"],
      "env": { "PLAKY115_API_KEY": "set-in-your-secret-store" }
    }
  }
}
```

Use an MCP client that supports protocol revision `2026-07-28`. The default
is curated tools with read scope. Browse bundled guides at `plaky://docs/index`. Raw, write, and
destructive tools must be enabled explicitly. Uploads accept base64 content plus
metadata and never arbitrary local filesystem paths. See the [MCP guide](mcp-server/README.md)
and [client installation snippets](docs/install-snippets.md).

stdio is the default transport. `--transport http` serves the same tools over
stateless Streamable HTTP on `127.0.0.1:3115/mcp` and requires a bearer token in
`PLAKY115_MCP_HTTP_TOKEN`. One process serves one API key, one mode, and one
scope set to every caller that presents the token; it has no OAuth, per-caller
scopes, or TLS. Curated and all modes also serve two bundled skills. See
[HTTP transport](mcp-server/README.md#http-transport),
[Skills](mcp-server/README.md#skills), and the
[HTTP trust boundary](SECURITY.md#mcp-http-transport).

## What ships

- Exact raw coverage for all **35 public operations** (18 GETs and 17 writes) across CLI and MCP.
- Hand-written, resource-oriented `PlakyClient` methods with generated schema
  types as type-only escape hatches.
- Move an item to a group, read or replace its subscribers, or set initial
  user and team subscribers at creation.
- Page helpers, `listAll`, async iterators, detailed item search, and
  deterministic spreadsheet-safe CSV export.
- Typed API, rate-limit, timeout, abort, connection, decode, unexpected-status,
  and read-only errors.
- Request/response metadata, rate-limit snapshots, custom fetch and headers,
  cancellation, and interceptors.
- Six curated MCP tools plus 35 raw tools (41 total with all scopes).
- Opt-in request pacing in the SDK and the CLI, a command list as JSON, and an
  agent skill for the CLI and the MCP server.
- Deterministic local code generation, package-content snapshots, consumer
  smoke tests, bounded inspected release tarballs, secret scanning, and
  immutable npm provenance checks.

Only `GET` requests can retry. Writes remain single-attempt even when an
idempotency key is present. Callers may attach an explicit key, but the public
Plaky contract does not promise write deduplication.

## Configuration

The tools read `PLAKY115_API_KEY`; `PLAKY115_API_KEY_AUTH` is a compatibility
fallback. Never commit keys or paste them into logs.

The default API host is `https://api.plaky.com`. If a workspace requires its
account-prefixed host, configure `https://<account>.api.plaky.com`:

- SDK: `new PlakyClient({ apiKey, serverURL })`
- CLI: `plaky115 --server-url https://<account>.api.plaky.com ...`
- MCP/live sweep: `PLAKY115_BASE_URL=https://<account>.api.plaky.com`

The API is page-based. `page` and `pageSize` are server parameters; SDK iterator
`limit` is a client-side yield cap. See [verified API behavior](docs/api-behavior.md).

## Surface map

```mermaid
flowchart LR
    spec["api-1.yaml<br/>+ overlays/"] --> openapi["plaky115-dx<br/>.openapi.yaml"]
    openapi --> types["generated<br/>schema types"]
    openapi --> meta["operation-<br/>metadata.json"]
    meta --> cliraw["generated CLI<br/>raw commands"]
    meta --> mcpraw["generated MCP<br/>raw tools"]
    types -. type-only escape hatch .-> sdk["hand-written SDK<br/>resources"]
    cliraw --> cli["curated CLI<br/>commands"]
    mcpraw --> mcp["curated MCP<br/>workflows"]
```

Generated artifacts are built locally and checked for deterministic drift. The
SDK runtime, resource methods, curated commands, workflows, pagination, and
error behavior remain hand-written and reviewable. See [surface ownership](docs/surfaces.md)
and [code generation](docs/codegen.md).

## Documentation

| Audience | Guide |
| --- | --- |
| SDK users | [TypeScript SDK](sdk/README.md) |
| CLI users | [Go CLI](cli/README.md), [recipes](docs/recipes.md) |
| MCP users | [MCP server](mcp-server/README.md), [host snippets](docs/install-snippets.md), [recipes](examples/mcp/recipes.md) |
| API behavior | [Verified wire behavior](docs/api-behavior.md) |
| Compatibility | [Public compatibility inventory](docs/compatibility-inventory.md) |
| Contributors | [Contributing](CONTRIBUTING.md), [API evolution](docs/api-evolution.md), [codegen](docs/codegen.md) |
| Security | [Security policy](SECURITY.md) |
| Maintainers | [Release checklist](docs/release-checklist.md), [action pin provenance](docs/release/action-pins.md) |
| History | [Changelog](CHANGELOG.md) |

Runnable, secret-free examples live in [`examples/`](examples/README.md).

## Development

Build with Node.js `>=22.12`, TypeScript `7.0.2`, Go `1.26.11`, Ruby `3.3`, and
Java 21 with pinned TLA+ tools `v1.7.4` (TLC 2.19, `TLA2TOOLS_JAR`). Release
validation also uses GoReleaser `2.15.2`.

```bash
npm --prefix sdk ci
npm --prefix mcp-server ci
(cd cli && go mod download)
npm run verify
```

`npm run verify` covers workflow policy, OpenAPI/metadata validation,
deterministic generation, TLA+ formal safety verification (`verify:formal`),
SDK/MCP lint and tests, Go tests/build, 35-operation parity, package audits,
consumer installation, secret scanning, and GoReleaser configuration.

For a focused documentation or package-surface check, run
`npm run docs:surface:test && npm run examples:check && npm run artifacts:audit`.
`npm run audit:production` checks published runtime dependencies; a full npm
audit also includes development-only generator and test tooling. Run
`npm run audit:all` to check both package dependency trees.

See [CONTRIBUTING.md](CONTRIBUTING.md) before changing generated surfaces or
public contracts.

## Live smoke

For GET-only proof, inject a rotated key securely, build the SDK, and run
`npm --prefix sdk run build && npm run live:read`. It does not create or modify
workspace data.

Use only an explicitly sacrificial workspace:

```bash
export PLAKY115_API_KEY=...
export PLAKY115_SMOKE_SPACE_ID=...
export PLAKY115_SMOKE_BOARD_ID=...
export PLAKY115_SMOKE_ALLOW_ARCHIVE=1
npm run live:sweep
```

The sweep runs API, SDK, CLI, and MCP probes with one UUID-scoped marker. It
must finish with zero discovered leftovers and zero tracked artifacts. Archive
acknowledgement is mandatory because the public API has no unarchive endpoint.
Read [the live-smoke contract](docs/live-smoke.md) first.

## Security and support

Report vulnerabilities through GitHub Security Advisories. Never include API
keys, signed download URLs, or real workspace data. See [SECURITY.md](SECURITY.md).

For API behavior questions or reproducible defects, open a GitHub issue with the
affected surface, version, minimal secret-free example, and observed response.

## License

[MIT](LICENSE). Published npm packages include the license text.
