// AUTO-GENERATED. Source: openapi/plaky115-operation-metadata.json operationId=listTeams
import { z } from "zod";
import { request } from "plaky115/runtime/http.js";
import type { McpToolDefinition } from "../../runtime/types.js";

const args = z.strictObject({
  page: z.number().int().min(1).max(2147483647).describe("Page number.").optional(),
  pageSize: z.number().int().min(1).max(2147483647).describe("Page size.").optional(),
});
const rawOutput = z.looseObject({ data: z.array(z.unknown()), hasMore: z.boolean() });
const output = rawOutput;

export const listTeamsTool: McpToolDefinition = {
  name: "plaky_list_teams",
  title: "List teams",
  description: "List Plaky teams visible to the API key. Other list operations rejected pageSize above 1000 on 2026-11-29.",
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
      ...(parsed.page !== undefined ? { page: parsed.page } : {}),
      ...(parsed.pageSize !== undefined ? { pageSize: parsed.pageSize } : {}),
    };
    const result = await request<Record<string, unknown>>({
      method: "GET",
      path: "/v1/public/teams",
      expectedStatuses: [200],
      query,
      operationId: "listTeams",
    }, ctx.requestOptions);
    rawOutput.parse(result);
    return ctx.respond(result, { compactKind: "raw" });
  },
};
