// AUTO-GENERATED. Source: openapi/plaky115-operation-metadata.json operationId=createWidget
import { z } from "zod";
import { request } from "plaky115/runtime/http.js";
import { exactJson } from "../../runtime/exact-json.js";
import type { McpToolDefinition } from "../../runtime/types.js";

const args = z.strictObject({
  body: exactJson(z.looseObject({ text: z.string().min(1) })).describe("JSON request body for createWidget fixture."),
});
const rawOutput = z.looseObject({});
const output = rawOutput.extend({ receipts: z.array(z.unknown()) });

export const createWidgetTool: McpToolDefinition = {
  name: "plaky_create_widget",
  title: "createWidget",
  description: "createWidget fixture description.",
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
      operation: "createWidget",
      targetIds: {},
      run: async () => {
        const result = await request<Record<string, unknown>>({
          method: "POST",
          path: "/v1/widgets",
          expectedStatuses: [201],
          body: parsed.body,
          operationId: "createWidget",
        }, ctx.requestOptions);
        rawOutput.parse(result);
        return result;
      },
    });
    return ctx.respond(result, { compactKind: "raw", includeReceipts: true });
  },
};
