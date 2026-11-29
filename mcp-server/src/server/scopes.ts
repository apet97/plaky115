import type { McpScope, McpToolDefinition } from "../runtime/types.js";
import { selectTools, UsageError, type Mode } from "./modes.js";

const SCOPES: readonly McpScope[] = ["read", "write", "destructive"];

export function filterByScopes(tools: McpToolDefinition[], allowed: Set<McpScope>): McpToolDefinition[] {
  return tools.filter((t) => t.scopes.every((s) => allowed.has(s)));
}

// The tools a mode and scope set mount. A selection that mounts none is a usage error naming each scope whose
// addition alone would mount one, so a server never starts with an empty tool list.
export function mountedTools(mode: Mode, scopes: Iterable<McpScope>): McpToolDefinition[] {
  const allowed = new Set(scopes);
  const candidates = selectTools(mode);
  const tools = filterByScopes(candidates, allowed);
  if (tools.length > 0) return tools;
  const held = [...allowed];
  const missing = SCOPES.filter((scope) => !allowed.has(scope) && filterByScopes(candidates, new Set([...held, scope])).length > 0);
  const selection = held.length === 0 ? "no scopes" : `scope${held.length === 1 ? "" : "s"} ${held.join(", ")}`;
  const remedy = missing.length > 0 ? `; add the ${missing.join(" or ")} scope` : "";
  throw new UsageError(`Mode ${mode} with ${selection} mounts no tools${remedy}.`);
}

export function parseScopes(values: string[]): McpScope[] {
  const out: McpScope[] = [];
  const seen = new Set<McpScope>();
  for (const v of values) {
    if (v !== "read" && v !== "write" && v !== "destructive") {
      throw new UsageError(`Invalid scope ${JSON.stringify(v)}; expected read, write, or destructive.`);
    }
    if (!seen.has(v)) {
      seen.add(v);
      out.push(v);
    }
  }
  return out.length > 0 ? out : ["read"];
}
