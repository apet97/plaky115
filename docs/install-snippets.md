# Install Snippets

Plaky115 is an unofficial toolkit for the Plaky public API. It is not an
official Plaky or CAKE.com package.

The SDK and MCP packages require Node.js `>=22.12`. Use an MCP host supporting
protocol revision `2026-07-28`. The default mode is curated with read scope.
Open `plaky://docs/index` in the host to browse bundled documentation.

## Claude Desktop

```json
{
  "mcpServers": {
    "plaky115": {
      "command": "npx",
      "args": ["--yes", "plaky115-mcp"],
      "env": {
        "PLAKY115_API_KEY": "set-this-in-your-secret-store"
      }
    }
  }
}
```

## Claude Code

```bash
claude mcp add plaky115 -- npx --yes plaky115-mcp
```

Set `PLAKY115_API_KEY` in the shell or Claude Code environment configuration.

## Cursor

This example explicitly enables all 41 tools for a host that needs writes.

```json
{
  "mcpServers": {
    "plaky115": {
      "command": "npx",
      "args": ["--yes", "plaky115-mcp", "--mode", "all", "--scope", "read", "--scope", "write", "--scope", "destructive"],
      "env": {
        "PLAKY115_API_KEY": "set-this-in-your-secret-store"
      }
    }
  }
}
```

## Local HTTP endpoint

For a host that connects to a URL instead of starting a process. The listener
binds `127.0.0.1:3115` and refuses every request without the bearer token.

```bash
export PLAKY115_API_KEY=...
export PLAKY115_MCP_HTTP_TOKEN="$(openssl rand -hex 32)"
npx --yes plaky115-mcp --transport http
```

Point the host at `http://127.0.0.1:3115/mcp` with the header
`Authorization: Bearer <token>`. Every caller holding the token acts with the
one API key and scope set the process started with. Read
[HTTP transport](../mcp-server/README.md#http-transport) before changing the
bind address.

## Local CLI

```bash
cd cli
go build -o plaky115 ./cmd/plaky115
export PLAKY115_API_KEY=...
./plaky115 doctor
./plaky115 raw list-spaces --page-size 5
```
