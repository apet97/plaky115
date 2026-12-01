// AUTO-GENERATED. Source: openapi/plaky115-operation-metadata.json operationId=createItemGroup
import { z } from "zod";
import { request } from "plaky115/runtime/http.js";
import { exactJson } from "../../runtime/exact-json.js";
import { int64Id } from "../../runtime/ids.js";
import type { McpToolDefinition } from "../../runtime/types.js";

const args = z.strictObject({
  spaceId: int64Id.describe("Represents unique space identifier across the system."),
  boardId: int64Id.describe("Represents unique board identifier across the system."),
  body: exactJson(z.looseObject({ title: z.string().min(1).max(255), color: z.string() })).describe("JSON request body for Create an item group."),
  includeRaw: z.boolean().describe("Also return the original API payload as raw. When it exceeds the raw size bound, rawOmitted: true is returned instead.").optional(),
});
const rawOutput = z.looseObject({ id: z.unknown() });
const output = rawOutput.extend({ receipts: z.array(z.unknown()) });

export const createItemGroupTool: McpToolDefinition = {
  name: "plaky_create_item_group",
  title: "Create item group",
  description: "Create an item group on one Plaky board. Body: title, color (#RRGGBB), and optionally ranking. color is required because the API answers HTTP 500 without it. Compact by default; includeRaw: true adds the full API payload.",
  scopes: ["write"],
  sensitiveOutput: false,
  annotations: {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: true,
  },
  inputSchema: args,
  outputSchema: output,
  async handler(input, ctx) {
    const parsed = args.parse(input);
    const result = await ctx.attempt.mutate({
      operation: "createItemGroup",
      targetIds: { spaceId: String(parsed.spaceId), boardId: String(parsed.boardId) },
      createdIdKey: "itemGroupId",
      run: async () => {
        const result = await request<Record<string, unknown>>({
          method: "POST",
          path: `/v1/public/spaces/${encodeURIComponent(String(parsed.spaceId))}/boards/${encodeURIComponent(String(parsed.boardId))}/item-groups`,
          expectedStatuses: [201],
          requireCreatedId: true,
          body: parsed.body,
          operationId: "createItemGroup",
        }, ctx.requestOptions);
        rawOutput.parse(result);
        return result;
      },
    });
    return ctx.respond(result, { compactKind: "itemGroup", includeReceipts: true, includeRaw: parsed.includeRaw === true });
  },
};
