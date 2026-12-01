// AUTO-GENERATED. Source: openapi/plaky115-operation-metadata.json operationId=archiveWidget
import { z } from "zod";
import { request } from "plaky115/runtime/http.js";
import type { McpToolDefinition } from "../../runtime/types.js";

const args = z.strictObject({
  widgetId: z.string().refine(value => value !== "" && value !== "." && value !== "..", "invalid path segment").describe("Widget identifier."),
});
const output = z.object({ ok: z.boolean(), receipts: z.array(z.unknown()) });

export const archiveWidgetTool: McpToolDefinition = {
  name: "plaky_archive_widget",
  title: "archiveWidget",
  description: "archiveWidget fixture description.",
  scopes: ["write"],
  sensitiveOutput: false,
  annotations: {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: true,
  },
  inputSchema: args,
  outputSchema: output,
  async handler(input, ctx) {
    const parsed = args.parse(input);
    await ctx.attempt.mutate({
      operation: "archiveWidget",
      targetIds: { widgetId: String(parsed.widgetId) },
      run: async () => {
        await request<void>({
          method: "PUT",
          path: `/v1/widgets/${encodeURIComponent(String(parsed.widgetId))}/archive`,
          expectedStatuses: [200],
          responseType: "void",
          operationId: "archiveWidget",
        }, ctx.requestOptions);
      },
    });
    return ctx.respond({ ok: true }, { compactKind: "raw", includeReceipts: true });
  },
};
