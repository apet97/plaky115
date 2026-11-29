// AUTO-GENERATED. Source: openapi/plaky115-operation-metadata.json operationId=updateItemField
import { z } from "zod";
import { request } from "plaky115/runtime/http.js";
import { exactJson } from "../../runtime/exact-json.js";
import { int64Id } from "../../runtime/ids.js";
import type { McpToolDefinition } from "../../runtime/types.js";

const args = z.strictObject({
  spaceId: int64Id.describe("Represents unique space identifier across the system."),
  boardId: int64Id.describe("Represents unique board identifier across the system."),
  itemId: int64Id.describe("Represents unique item identifier across the system."),
  itemFieldKey: z.string().refine(value => value !== "" && value !== "." && value !== "..", "invalid path segment").describe("Represents key of the field."),
  body: exactJson(z.looseObject({ value: z.unknown().nonoptional() })).describe("JSON request body for Update one item field."),
  includeRaw: z.boolean().describe("Also return the original API payload as raw. When it exceeds the raw size bound, rawOmitted: true is returned instead.").optional(),
});
const rawOutput = z.looseObject({ fields: z.array(z.unknown()).optional() });
const output = rawOutput.extend({ receipts: z.array(z.unknown()) });

export const updateItemFieldTool: McpToolDefinition = {
  name: "plaky_update_item_field",
  title: "Update item field",
  description: "Replace the stored value of one field on one Plaky item. {\"value\": null} clears it, except that STATUS, LINK and TIMELINE fields reject null (HTTP 400). DEPENDENCY field values are read-only (HTTP 400 ILLEGAL_ATTRIBUTE_VALUE). Compact by default; includeRaw: true adds the full API payload, including field values.",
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
      operation: "updateItemField",
      targetIds: { spaceId: String(parsed.spaceId), boardId: String(parsed.boardId), itemId: String(parsed.itemId) },
      run: async () => {
        const result = await request<Record<string, unknown>>({
          method: "PATCH",
          path: `/v1/public/spaces/${encodeURIComponent(String(parsed.spaceId))}/boards/${encodeURIComponent(String(parsed.boardId))}/items/${encodeURIComponent(String(parsed.itemId))}/fields/${encodeURIComponent(String(parsed.itemFieldKey))}`,
          expectedStatuses: [200],
          body: parsed.body,
          operationId: "updateItemField",
        }, ctx.requestOptions);
        rawOutput.parse(result);
        return result;
      },
    });
    return ctx.respond(result, { compactKind: "item", includeReceipts: true, includeRaw: parsed.includeRaw === true });
  },
};
