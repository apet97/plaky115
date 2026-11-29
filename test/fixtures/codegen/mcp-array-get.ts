// AUTO-GENERATED. Source: openapi/plaky115-operation-metadata.json operationId=listWidgetFiles
import { z } from "zod";
import { request } from "plaky115/runtime/http.js";
import type { McpToolDefinition } from "../../runtime/types.js";

const args = z.strictObject({
  widgetId: z.string().refine(value => value !== "" && value !== "." && value !== "..", "invalid path segment").describe("Widget identifier."),
});
const rawOutput = z.array(z.unknown());
const output = z.object({ data: rawOutput, hasMore: z.literal(false) });

export const listWidgetFilesTool: McpToolDefinition = {
  name: "plaky_list_widget_files",
  title: "listWidgetFiles",
  description: "listWidgetFiles fixture description.",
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
    const result = await request<unknown[]>({
      method: "GET",
      path: `/v1/widgets/${encodeURIComponent(String(parsed.widgetId))}/files`,
      expectedStatuses: [200],
      operationId: "listWidgetFiles",
    }, ctx.requestOptions);
    rawOutput.parse(result);
    return ctx.respond(result, { compactKind: "itemFile" });
  },
};
