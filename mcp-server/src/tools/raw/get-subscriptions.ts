// AUTO-GENERATED. Source: openapi/plaky115-operation-metadata.json operationId=getSubscriptions
import { z } from "zod";
import { request } from "plaky115/runtime/http.js";
import { int64Id } from "../../runtime/ids.js";
import type { McpToolDefinition } from "../../runtime/types.js";

const args = z.strictObject({
  spaceId: int64Id.describe("Represents unique space identifier across the system."),
  boardId: int64Id.describe("Represents unique board identifier across the system."),
  itemId: int64Id.describe("Represents unique item identifier across the system."),
});
const rawOutput = z.looseObject({ teams: z.array(z.unknown()).optional(), users: z.array(z.unknown()).optional() });
const output = rawOutput;

export const getSubscriptionsTool: McpToolDefinition = {
  name: "plaky_get_subscriptions",
  title: "List item subscribers",
  description: "Retrieve the users and teams subscribed to an item.",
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
    const result = await request<Record<string, unknown>>({
      method: "GET",
      path: `/v1/public/spaces/${encodeURIComponent(String(parsed.spaceId))}/boards/${encodeURIComponent(String(parsed.boardId))}/items/${encodeURIComponent(String(parsed.itemId))}/subscriptions`,
      expectedStatuses: [200],
      operationId: "getSubscriptions",
    }, ctx.requestOptions);
    rawOutput.parse(result);
    return ctx.respond(result, { compactKind: "raw" });
  },
};
