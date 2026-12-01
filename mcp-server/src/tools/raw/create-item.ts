// AUTO-GENERATED. Source: openapi/plaky115-operation-metadata.json operationId=createItem
import { z } from "zod";
import { request } from "plaky115/runtime/http.js";
import { exactJson } from "../../runtime/exact-json.js";
import { int64Id, int64IdArrays } from "../../runtime/ids.js";
import type { McpToolDefinition } from "../../runtime/types.js";

const args = z.strictObject({
  spaceId: int64Id.describe("Represents unique space identifier across the system."),
  boardId: int64Id.describe("Represents unique board identifier across the system."),
  body: exactJson(z.record(z.string(), z.unknown()).superRefine(int64IdArrays(["subscribedTeamIds", "subscribedUserIds"]))).describe("JSON request body for Create an item."),
  includeRaw: z.boolean().describe("Also return the original API payload as raw. When it exceeds the raw size bound, rawOmitted: true is returned instead.").optional(),
});
const rawOutput = z.looseObject({ id: z.unknown(), fields: z.array(z.unknown()).nullish() });
const output = rawOutput.extend({ receipts: z.array(z.unknown()) });

export const createItemTool: McpToolDefinition = {
  name: "plaky_create_item",
  title: "Create item",
  description: "Create a Plaky item. Body, all optional: title, groupId or groupTitle, parentId (for a subitem), fields (values by field key or title), subscribedUserIds and subscribedTeamIds. DEPENDENCY field values are read-only (HTTP 400 ILLEGAL_ATTRIBUTE_VALUE). Compact by default; includeRaw: true adds the full API payload, including field values.",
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
      operation: "createItem",
      targetIds: { spaceId: String(parsed.spaceId), boardId: String(parsed.boardId), ...(parsed.body?.["groupId"] != null ? { groupId: int64Id.parse(parsed.body?.["groupId"]) } : {}), ...(parsed.body?.["parentId"] != null ? { parentId: int64Id.parse(parsed.body?.["parentId"]) } : {}) },
      createdIdKey: "itemId",
      run: async () => {
        const result = await request<Record<string, unknown>>({
          method: "POST",
          path: `/v1/public/spaces/${encodeURIComponent(String(parsed.spaceId))}/boards/${encodeURIComponent(String(parsed.boardId))}/items`,
          expectedStatuses: [201],
          requireCreatedId: true,
          body: parsed.body,
          operationId: "createItem",
        }, ctx.requestOptions);
        rawOutput.parse(result);
        return result;
      },
    });
    return ctx.respond(result, { compactKind: "item", includeReceipts: true, includeRaw: parsed.includeRaw === true });
  },
};
