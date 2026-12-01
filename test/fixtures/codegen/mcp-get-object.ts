// AUTO-GENERATED. Source: openapi/plaky115-operation-metadata.json operationId=getWidget
import { z } from "zod";
import { request } from "plaky115/runtime/http.js";
import { boundedArray } from "../../runtime/bounded-array.js";
import { int64Id } from "../../runtime/ids.js";
import type { McpToolDefinition } from "../../runtime/types.js";

const args = z.strictObject({
  widgetId: int64Id.describe("Widget identifier."),
  status: z.enum(["OPEN","DONE"]).describe("Status filter.").optional(),
  limit: z.number().int().describe("Result limit.").optional(),
  labels: boundedArray(z.array(z.string())).describe("Labels to match.").optional(),
  includeRaw: z.boolean().describe("Also return the original API payload as raw. When it exceeds the raw size bound, rawOmitted: true is returned instead.").optional(),
});
const rawOutput = z.looseObject({});
const output = rawOutput;

export const getWidgetTool: McpToolDefinition = {
  name: "plaky_get_widget",
  title: "getWidget",
  description: "getWidget fixture description. Compact by default; includeRaw: true adds the full API payload, including field values.",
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
      ...(parsed.status !== undefined ? { status: parsed.status } : {}),
      ...(parsed.limit !== undefined ? { limit: parsed.limit } : {}),
      ...(parsed.labels !== undefined ? { labels: parsed.labels } : {}),
    };
    const result = await request<Record<string, unknown>>({
      method: "GET",
      path: `/v1/widgets/${encodeURIComponent(String(parsed.widgetId))}`,
      expectedStatuses: [200],
      query,
      queryArrayFormat: {"labels":"repeat"},
      operationId: "getWidget",
    }, ctx.requestOptions);
    rawOutput.parse(result);
    return ctx.respond(result, { compactKind: "item", includeRaw: parsed.includeRaw === true });
  },
};
