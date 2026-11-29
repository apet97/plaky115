// AUTO-GENERATED. Source: openapi/plaky115-operation-metadata.json operationId=getBoard
import { z } from "zod";
import { request } from "plaky115/runtime/http.js";
import { int64Id } from "../../runtime/ids.js";
import type { McpToolDefinition } from "../../runtime/types.js";

const args = z.strictObject({
  spaceId: int64Id.describe("Represents unique space identifier across the system."),
  boardId: int64Id.describe("Represents unique board identifier across the system."),
  includeRaw: z.boolean().describe("Also return the original API payload as raw. When it exceeds the raw size bound, rawOmitted: true is returned instead.").optional(),
});
const rawOutput = z.looseObject({ fields: z.array(z.unknown()).optional(), groups: z.array(z.unknown()).optional() });
const output = rawOutput;

export const getBoardTool: McpToolDefinition = {
  name: "plaky_get_board",
  title: "Get board",
  description: "Retrieve one Plaky board by space ID and board ID. Compact by default; includeRaw: true adds the full API payload, including field definitions and groups.",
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
      path: `/v1/public/spaces/${encodeURIComponent(String(parsed.spaceId))}/boards/${encodeURIComponent(String(parsed.boardId))}`,
      expectedStatuses: [200],
      operationId: "getBoard",
    }, ctx.requestOptions);
    rawOutput.parse(result);
    return ctx.respond(result, { compactKind: "board", includeRaw: parsed.includeRaw === true });
  },
};
