import { z } from "zod";
import { workflowHandlers, type McpToolDefinition } from "../../runtime/types.js";
import { executeWorkflow, mutationWorkflowInputSchema } from "./execute-workflow.js";

export const executeMutationWorkflowTool: McpToolDefinition = {
  name: "plaky_execute_mutation_workflow",
  title: "Execute a Plaky mutation workflow",
  description: "Create and update items, comments, groups and files, move items, or replace subscribers. Replacement requires destructive scope. Set dryRun=false to write.",
  scopes: ["read", "write"],
  annotations: {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: false,
    openWorldHint: true,
  },
  ...workflowHandlers(mutationWorkflowInputSchema, executeWorkflow),
  outputSchema: z.looseObject({}),
};
