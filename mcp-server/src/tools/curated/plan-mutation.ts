import { z } from "zod";
import { workflowHandlers, type McpToolDefinition } from "../../runtime/types.js";
import { MUTATION_WORKFLOW_IDS, mutationPlanInputSchema, previewMutation } from "./execute-workflow.js";

export const planMutationTool: McpToolDefinition = {
  name: "plaky_plan_mutation",
  title: "Plan a Plaky mutation",
  description: "Validate, resolve exact targets, and return a safe dry-run plan for a supported mutation workflow.",
  scopes: ["read"],
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: true,
  },
  ...workflowHandlers(mutationPlanInputSchema, previewMutation),
  outputSchema: z.object({
    workflowId: z.enum(MUTATION_WORKFLOW_IDS),
    dryRun: z.literal(true),
    input: z.record(z.string(), z.unknown()),
    preview: z.record(z.string(), z.unknown()).optional(),
    writeCount: z.number().int().positive(),
    destructive: z.boolean(),
    requiredScopes: z.array(z.enum(["read", "write", "destructive"])),
    note: z.string(),
  }),
};
