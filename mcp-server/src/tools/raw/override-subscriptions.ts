// AUTO-GENERATED. Source: openapi/plaky115-operation-metadata.json operationId=overrideSubscriptions
import { z } from "zod";
import { request } from "plaky115/runtime/http.js";
import { exactJson } from "../../runtime/exact-json.js";
import { int64Id, int64IdArrays } from "../../runtime/ids.js";
import type { McpToolDefinition } from "../../runtime/types.js";

const args = z.strictObject({
  spaceId: int64Id.describe("Represents unique space identifier across the system."),
  boardId: int64Id.describe("Represents unique board identifier across the system."),
  itemId: int64Id.describe("Represents unique item identifier across the system."),
  body: exactJson(z.looseObject({ userIds: z.unknown().nonoptional(), teamIds: z.unknown().nonoptional() }).superRefine(int64IdArrays(["teamIds", "userIds"]))).describe("JSON request body for Override item subscriptions."),
});
const output = z.object({ ok: z.boolean(), receipts: z.array(z.unknown()) });

export const overrideSubscriptionsTool: McpToolDefinition = {
  name: "plaky_override_subscriptions",
  title: "Override item subscriptions",
  description: "Replace all subscribers of one Plaky item with the users in userIds and the teams in teamIds. Empty arrays remove everyone.",
  scopes: ["write","destructive"],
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
    await ctx.attempt.mutate({
      operation: "overrideSubscriptions",
      targetIds: { spaceId: String(parsed.spaceId), boardId: String(parsed.boardId), itemId: String(parsed.itemId) },
      run: async () => {
        await request<void>({
          method: "PUT",
          path: `/v1/public/spaces/${encodeURIComponent(String(parsed.spaceId))}/boards/${encodeURIComponent(String(parsed.boardId))}/items/${encodeURIComponent(String(parsed.itemId))}/subscriptions`,
          expectedStatuses: [200],
          body: parsed.body,
          responseType: "void",
          operationId: "overrideSubscriptions",
        }, ctx.requestOptions);
      },
    });
    return ctx.respond({ ok: true }, { compactKind: "raw", includeReceipts: true });
  },
};
