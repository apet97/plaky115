// AUTO-GENERATED. Source: openapi/plaky115-operation-metadata.json operationId=getItemFileDownload
import { z } from "zod";
import { request } from "plaky115/runtime/http.js";
import { int64Id } from "../../runtime/ids.js";
import type { McpToolDefinition } from "../../runtime/types.js";

const args = z.strictObject({
  spaceId: int64Id.describe("Represents unique space identifier across the system."),
  boardId: int64Id.describe("Represents unique board identifier across the system."),
  itemId: int64Id.describe("Represents unique item identifier across the system."),
  itemFileId: int64Id.describe("Represents unique item file identifier across the system."),
});
const rawOutput = z.looseObject({ url: z.url().refine((value) => value.startsWith("https://"), "must use HTTPS"), expiresInSeconds: z.union([z.string(), z.number()]).refine(value => int64Id.safeParse(value).success).optional() });
const output = rawOutput;

export const getItemFileDownloadTool: McpToolDefinition = {
  name: "plaky_get_item_file_download",
  title: "Get item file download",
  description: "Return a temporary download link for one Plaky item file.",
  scopes: ["read"],
  sensitiveOutput: true,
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
      path: `/v1/public/spaces/${encodeURIComponent(String(parsed.spaceId))}/boards/${encodeURIComponent(String(parsed.boardId))}/items/${encodeURIComponent(String(parsed.itemId))}/files/${encodeURIComponent(String(parsed.itemFileId))}/download`,
      expectedStatuses: [200],
      sensitiveOutput: true,
      operationId: "getItemFileDownload",
    }, ctx.requestOptions);
    rawOutput.parse(result);
    return ctx.respond(result, { compactKind: "downloadLink" });
  },
};
