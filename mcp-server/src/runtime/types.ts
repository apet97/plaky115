import type { ZodType } from "zod";
import type { MutationPhase, MutationReceipt, PlakyClient, PlakyRequestOptions } from "plaky115";
import type { McpMutationAttempt } from "./attempts.js";

export type McpScope = "read" | "write" | "destructive";
export type CompactKind = "raw" | "item" | "board" | "space" | "workspace" | "comment" | "itemGroup" | "itemFile" | "downloadLink";

export type McpRespondOptions = {
  compactKind?: CompactKind;
  includeReceipts?: boolean;
  includeRaw?: boolean;
  summary?: string;
};

export type McpToolResponse = {
  content: Array<{ type: "text"; text: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};

export type McpToolErrorCategory = "api" | "timeout" | "connection" | "decode" | "abort" | "validation" | "usage" | "plaky";

export type McpToolErrorViolation = {
  fieldName?: string;
  message?: string;
};

export type McpToolError = {
  category: McpToolErrorCategory;
  name: string;
  message: string;
  retryable: boolean;
  status?: number;
  code?: string | number;
  /** Plaky `errorLabel`, such as `INVALID_ARGUMENT`. Present only for API errors that carry one. */
  label?: string;
  /** Bounded copy of the Plaky validation `violations`, naming the request fields to fix. */
  violations?: McpToolErrorViolation[];
  path?: string;
  requestId?: string;
  retryAfterMs?: number;
  attempted?: boolean;
  mayHaveCommitted?: boolean;
  phase?: MutationPhase;
  receipts?: readonly MutationReceipt[];
};

export type McpToolErrorEnvelope = {
  error: McpToolError;
};

export type McpToolContext = {
  scopes: ReadonlySet<McpScope>;
  client: PlakyClient;
  requestOptions: PlakyRequestOptions;
  signal: AbortSignal;
  respond(value: unknown, opts?: McpRespondOptions): McpToolResponse;
  progress(progress: number, total: number, message: string): Promise<void>;
  attempt: McpMutationAttempt;
};

export type McpToolAnnotations = {
  readOnlyHint: boolean;
  destructiveHint: boolean;
  idempotentHint: boolean;
  openWorldHint: boolean;
};

export type McpToolDefinition = {
  name: string;
  title: string;
  description: string;
  scopes: McpScope[];
  sensitiveOutput?: boolean;
  annotations: McpToolAnnotations;
  inputSchema: ZodType;
  outputSchema?: ZodType;
  handler: ToolHandler;
  validatedHandler?: ToolHandler;
};

type ToolHandler = (input: unknown, ctx: McpToolContext) => unknown;

export function workflowHandlers<T>(inputSchema: ZodType<T>, run: (input: T, ctx: McpToolContext) => unknown) {
  return {
    inputSchema,
    handler: (input: unknown, ctx: McpToolContext) => run(inputSchema.parse(input), ctx),
    validatedHandler: (input: unknown, ctx: McpToolContext) => run(input as T, ctx),
  };
}
