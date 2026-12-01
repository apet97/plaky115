// AUTO-GENERATED. Source: openapi/plaky115-operation-metadata.json operationId=listSpaces
import { z } from "zod";
import { request } from "plaky115/runtime/http.js";
import { boundedArray } from "../../runtime/bounded-array.js";
import type { McpToolDefinition } from "../../runtime/types.js";

const args = z.strictObject({
  expand: boundedArray(z.array(z.enum(["board"]))).describe("Comma-separated list of relationships to be expanded into full objects.").optional(),
  page: z.number().int().min(1).max(2147483647).describe("Page number.").optional(),
  pageSize: z.number().int().min(1).max(2147483647).describe("Page size.").optional(),
  includeRaw: z.boolean().describe("Also return the original API payload as raw. When it exceeds the raw size bound, rawOmitted: true is returned instead.").optional(),
});
const rawOutput = z.looseObject({ data: z.array(z.unknown()), hasMore: z.boolean() });
const output = rawOutput;

export const listSpacesTool: McpToolDefinition = {
  name: "plaky_list_spaces",
  title: "List spaces",
  description: "List Plaky spaces visible to the API key, optionally embedding boards. The API rejected pageSize above 1000 on 2026-11-29. Compact by default; includeRaw: true adds the full API payload. If rawOmitted is true, retry with a smaller pageSize.",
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
      ...(parsed.page !== undefined ? { page: parsed.page } : {}),
      ...(parsed.pageSize !== undefined ? { pageSize: parsed.pageSize } : {}),
    };
    const result = await request<Record<string, unknown>>({
      method: "GET",
      path: "/v1/public/spaces",
      expectedStatuses: [200],
      query,
      queryArrayFormat: {"expand":"comma"},
      operationId: "listSpaces",
    }, ctx.requestOptions);
    rawOutput.parse(result);
    return ctx.respond(result, { compactKind: "space", includeRaw: parsed.includeRaw === true });
  },
};
