// AUTO-GENERATED. Source: openapi/plaky115-operation-metadata.json operationId=listUsers
import { z } from "zod";
import { request } from "plaky115/runtime/http.js";
import { boundedArray } from "../../runtime/bounded-array.js";
import type { McpToolDefinition } from "../../runtime/types.js";

const args = z.strictObject({
  emails: boundedArray(z.array(z.string()).refine((value) => new Set(value).size === value.length, "must contain unique items")).describe("If provided, you will get list of users filtered for the provided emails").optional(),
  status: z.enum(["ACTIVE","PENDING","INACTIVE"]).describe("If provided, you will get list of users filtered for the provided status").optional(),
  type: z.enum(["OWNER","ADMIN","MEMBER","VIEWER"]).describe("If provided, you will get list of users filtered for the provided type").optional(),
  page: z.number().int().min(1).max(2147483647).describe("Page number.").optional(),
  pageSize: z.number().int().min(1).max(2147483647).describe("Page size.").optional(),
});
const rawOutput = z.looseObject({ data: z.array(z.unknown()), hasMore: z.boolean() });
const output = rawOutput;

export const listUsersTool: McpToolDefinition = {
  name: "plaky_list_users",
  title: "List users",
  description: "List Plaky users, optionally filtered by email, status, or role. The API rejected pageSize above 1000 on 2026-11-29.",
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
      ...(parsed.emails !== undefined ? { emails: parsed.emails } : {}),
      ...(parsed.status !== undefined ? { status: parsed.status } : {}),
      ...(parsed.type !== undefined ? { type: parsed.type } : {}),
      ...(parsed.page !== undefined ? { page: parsed.page } : {}),
      ...(parsed.pageSize !== undefined ? { pageSize: parsed.pageSize } : {}),
    };
    const result = await request<Record<string, unknown>>({
      method: "GET",
      path: "/v1/public/users",
      expectedStatuses: [200],
      query,
      queryArrayFormat: {"emails":"repeat"},
      operationId: "listUsers",
    }, ctx.requestOptions);
    rawOutput.parse(result);
    return ctx.respond(result, { compactKind: "raw" });
  },
};
