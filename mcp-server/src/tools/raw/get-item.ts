// AUTO-GENERATED. Source: openapi/plaky115-operation-metadata.json operationId=getItem
import { z } from "zod";
import { request } from "plaky115/runtime/http.js";
import { boundedArray } from "../../runtime/bounded-array.js";
import { int64Id } from "../../runtime/ids.js";
import type { McpToolDefinition } from "../../runtime/types.js";

const args = z.strictObject({
  spaceId: int64Id.describe("Represents unique space identifier across the system."),
  boardId: int64Id.describe("Represents unique board identifier across the system."),
  itemId: int64Id.describe("Represents unique item identifier across the system."),
  expand: boundedArray(z.array(z.enum(["space","board","group","createdBy","parent","subscriptions","fields"]))).describe("Comma-separated list of relationships to expand into full objects instead of IDs.").optional(),
  includeRaw: z.boolean().describe("Also return the original API payload as raw. When it exceeds the raw size bound, rawOmitted: true is returned instead.").optional(),
});
const rawOutput = z.looseObject({ fields: z.array(z.unknown()).nullish() });
const output = rawOutput;

export const getItemTool: McpToolDefinition = {
  name: "plaky_get_item",
  title: "Get item",
  description: "Retrieve one Plaky item by ID. Compact by default; includeRaw: true adds the full API payload, including field values.",
  scopes: ["read"],
  sensitiveOutput: false,
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: true,
  },
  inputSchema: args,
  outputSchema: output,
  async handler(input, ctx) {
    const parsed = args.parse(input);
    const query = {
      ...(parsed.expand !== undefined ? { expand: parsed.expand } : {}),
    };
    const result = await request<Record<string, unknown>>({
      method: "GET",
      path: `/v1/public/spaces/${encodeURIComponent(String(parsed.spaceId))}/boards/${encodeURIComponent(String(parsed.boardId))}/items/${encodeURIComponent(String(parsed.itemId))}`,
      expectedStatuses: [200],
      query,
      queryArrayFormat: {"expand":"comma"},
      operationId: "getItem",
    }, ctx.requestOptions);
    rawOutput.parse(result);
    return ctx.respond(result, { compactKind: "item", includeRaw: parsed.includeRaw === true });
  },
};
