// AUTO-GENERATED. Source: openapi/plaky115-operation-metadata.json operationId=updateItemFields
import { z } from "zod";
import { request } from "plaky115/runtime/http.js";
import { exactJson } from "../../runtime/exact-json.js";
import { int64Id } from "../../runtime/ids.js";
import type { McpToolDefinition } from "../../runtime/types.js";

const args = z.strictObject({
  spaceId: int64Id.describe("Represents unique space identifier across the system."),
  boardId: int64Id.describe("Represents unique board identifier across the system."),
  itemId: int64Id.describe("Represents unique item identifier across the system."),
  body: exactJson(z.record(z.string(), z.unknown())).describe("JSON request body for Update item fields."),
  includeRaw: z.boolean().describe("Also return the original API payload as raw. When it exceeds the raw size bound, rawOmitted: true is returned instead.").optional(),
});
const rawOutput = z.looseObject({ fields: z.array(z.unknown()).optional() });
const output = rawOutput.extend({ receipts: z.array(z.unknown()) });

export const updateItemFieldsTool: McpToolDefinition = {
  name: "plaky_update_item_fields",
  title: "Update item fields",
  description: "Update several field values on one Plaky item, keyed by field key or title. The update is atomic: one unknown field rejects the whole request. DEPENDENCY field values are read-only (HTTP 400 ILLEGAL_ATTRIBUTE_VALUE). Compact by default; includeRaw: true adds the full API payload, including field values.",
  scopes: ["write"],
  sensitiveOutput: false,
  annotations: {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: true,
    openWorldHint: true,
  },
  inputSchema: args,
  outputSchema: output,
  async handler(input, ctx) {
    const parsed = args.parse(input);
    const result = await ctx.attempt.mutate({
      operation: "updateItemFields",
      targetIds: { spaceId: String(parsed.spaceId), boardId: String(parsed.boardId), itemId: String(parsed.itemId) },
      run: async () => {
        const result = await request<Record<string, unknown>>({
          method: "PATCH",
          path: `/v1/public/spaces/${encodeURIComponent(String(parsed.spaceId))}/boards/${encodeURIComponent(String(parsed.boardId))}/items/${encodeURIComponent(String(parsed.itemId))}/fields`,
          expectedStatuses: [200],
          body: parsed.body,
          operationId: "updateItemFields",
        }, ctx.requestOptions);
        rawOutput.parse(result);
        return result;
      },
    });
    return ctx.respond(result, { compactKind: "item", includeReceipts: true, includeRaw: parsed.includeRaw === true });
  },
};
