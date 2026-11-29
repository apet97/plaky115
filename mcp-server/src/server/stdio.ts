import { serveStdio, StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { parseArgs } from "node:util";
import { buildServer, startPlakyHttpServer, DEFAULT_MCP_HTTP_MAX_BODY_BYTES, MAX_MCP_HTTP_BODY_BYTES } from "./index.js";
import { parseMode, UsageError } from "./modes.js";
import { formatStartupError } from "./presentation.js";
import { mountedTools, parseScopes } from "./scopes.js";
import { resolveServerURL } from "./config.js";

function cliOptions() {
  try {
    return parseArgs({
      options: {
        transport: { type: "string", default: "stdio" },
        host: { type: "string" },
        port: { type: "string" },
        path: { type: "string" },
        "allowed-host": { type: "string", multiple: true },
        "allowed-origin": { type: "string", multiple: true },
        "allow-remote-bind": { type: "boolean" },
        "max-body-bytes": { type: "string" },
        mode: { type: "string", default: "curated" },
        scope: { type: "string", multiple: true, default: [] as string[] },
        "server-url": { type: "string" },
        help: { type: "boolean", default: false },
      },
      strict: true,
      allowPositionals: false,
    }).values;
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : String(error));
  }
}

async function main(): Promise<void> {
  if (process.argv.slice(2).includes("--help")) {
    process.stdout.write(helpText());
    return;
  }
  const values = cliOptions();
  const transport = values.transport;
  if (transport !== "stdio" && transport !== "http") throw new UsageError("--transport must be stdio or http.");
  const httpFlags = ["host", "port", "path", "allowed-host", "allowed-origin", "allow-remote-bind", "max-body-bytes"] as const;
  if (transport === "stdio" && httpFlags.some(flag => values[flag] !== undefined)) {
    throw new UsageError("HTTP options require --transport http.");
  }
  const port = values.port === undefined ? 3115 : Number(values.port);
  if (values.port !== undefined && (!/^\d+$/.test(values.port) || port > 65535)) {
    throw new UsageError("--port must be an integer between 0 and 65535.");
  }
  const maxBodyBytes = values["max-body-bytes"];
  // Canonical decimal only, and short enough that Number() is exact before the range check.
  if (maxBodyBytes !== undefined && (!/^[1-9]\d{0,7}$/.test(maxBodyBytes) || Number(maxBodyBytes) > MAX_MCP_HTTP_BODY_BYTES)) {
    throw new UsageError(`--max-body-bytes must be an integer between 1 and ${MAX_MCP_HTTP_BODY_BYTES}.`);
  }
  const mode = parseMode(values.mode);
  const scopes = parseScopes(values.scope);
  mountedTools(mode, scopes);
  const serverURL = resolveServerURL(
    values["server-url"],
    process.env,
  );

  const apiKey = process.env["PLAKY115_API_KEY"] ?? process.env["PLAKY115_API_KEY_AUTH"] ?? "";
  if (!apiKey) {
    process.stderr.write("PLAKY115_API_KEY (or PLAKY115_API_KEY_AUTH) is required.\n");
    process.exit(1);
  }

  const options = {
    apiKey,
    mode,
    scopes,
    ...(serverURL === undefined ? {} : { serverURL }),
  };
  if (transport === "http") {
    const authToken = process.env["PLAKY115_MCP_HTTP_TOKEN"];
    if (!authToken) throw new Error("PLAKY115_MCP_HTTP_TOKEN is required for HTTP.");
    const listener = await startPlakyHttpServer({
      ...options, authToken, port,
      ...(values.host === undefined ? {} : { host: values.host }),
      ...(values.path === undefined ? {} : { path: values.path }),
      ...(values["allowed-host"] === undefined ? {} : { allowedHostnames: values["allowed-host"] }),
      ...(values["allowed-origin"] === undefined ? {} : { allowedOrigins: values["allowed-origin"] }),
      allowRemoteBind: values["allow-remote-bind"] === true,
      ...(maxBodyBytes === undefined ? {} : { maxRequestBodySize: Number(maxBodyBytes) }),
    });
    const shutdown = () => {
      void listener.close().catch(() => { process.exitCode = 1; });
    };
    process.once("SIGINT", shutdown);
    process.once("SIGTERM", shutdown);
    const safeUrl = formatStartupError(listener.url.replaceAll(authToken, "[REDACTED]").replaceAll(apiKey, "[REDACTED]"));
    process.stderr.write(`${safeUrl} mode=${mode} scopes=${scopes.join(",")}\n`);
    return;
  }
  const { server } = buildServer(options);
  serveStdio(() => server, { transport: new StdioServerTransport(), legacy: "reject" });
}

function helpText(): string {
  return [
    "plaky115-mcp — Unofficial Plaky MCP server",
    "",
    "MCP protocol revision 2026-07-28. Curated and all modes serve the plaky115 workspace discovery and safe mutation skills.",
    "",
    "Usage: mcp [--mode curated|generated|all] [--scope read|write|destructive ...]",
    "           [--server-url https://api.plaky.com] [--transport stdio|http] (default stdio)",
    "",
    "HTTP options:",
    "  --host <addr> --port <num> --path <path>   Defaults to 127.0.0.1, 3115, /mcp",
    "  --allowed-host <hostname>                 Repeat for each permitted Host hostname",
    "  --allowed-origin <origin>                 Repeat for each permitted browser origin",
    "  --allow-remote-bind                       Requires --allowed-host and a 32-character or longer token",
    `  --max-body-bytes <num>                    Request body limit in bytes, 1 to ${MAX_MCP_HTTP_BODY_BYTES} (default ${DEFAULT_MCP_HTTP_MAX_BODY_BYTES})`,
    "",
    "Environment:",
    "  PLAKY115_API_KEY        Plaky API key (preferred)",
    "  PLAKY115_API_KEY_AUTH   Legacy fallback",
    "  PLAKY115_MCP_HTTP_TOKEN Separate HTTP bearer token, at least 16 characters",
    "  PLAKY115_BASE_URL       API origin when --server-url is omitted",
    "",
    "Server URL precedence: --server-url > PLAKY115_BASE_URL > SDK default",
    "",
    "Modes:",
    "  curated    Curated workflow tools only",
    "  generated  One tool per raw operation",
    "  all        Both curated and raw tools",
    "",
    "Mode defaults to curated. Scopes default to read when --scope is omitted.",
    "Request broad access explicitly with --mode all and repeated --scope flags.",
    "Every curated tool needs read. A selection that mounts no tool is a usage error.",
    "",
  ].join("\n");
}

main().catch((err) => {
  const error = err instanceof Error ? err : new Error(String(err));
  const message = formatStartupError(error);
  if (error instanceof UsageError) {
    process.stderr.write(`${message}\nRun with --help for usage.\n`);
    process.exit(error.exitCode);
  }
  process.stderr.write(`mcp-server failed: ${message}\n`);
  process.exit(1);
});
