// AUTO-GENERATED. Source: openapi/plaky115-operation-metadata.json operationId=getCurrentUser
import { z } from "zod";
import { request } from "plaky115/runtime/http.js";
import type { McpToolDefinition } from "../../runtime/types.js";

const args = z.strictObject({
});
const rawOutput = z.looseObject({});
const output = rawOutput;

export const getCurrentUserTool: McpToolDefinition = {
  name: "plaky_get_current_user",
  title: "Get current user",
  description: "Retrieve the user associated with the provided API key.",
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
  async handler(_input, ctx) {
    const result = await request<Record<string, unknown>>({
      method: "GET",
      path: "/v1/public/users/me",
      expectedStatuses: [200],
      operationId: "getCurrentUser",
    }, ctx.requestOptions);
    rawOutput.parse(result);
    return ctx.respond(result, { compactKind: "raw" });
  },
};
