import { z } from "zod";
import { workflowHandlers, type McpToolDefinition } from "../../runtime/types.js";
import { executeWorkflow, readWorkflowInputSchema } from "./execute-workflow.js";

export const executeReadWorkflowTool: McpToolDefinition = {
  name: "plaky_execute_read_workflow",
  title: "Execute a read-only Plaky workflow",
  description: "Read Plaky data: workspace.map, boards.describe (groups, fields, options and accepted values), completeness-aware items.search, items.get, items.getSubscriptions, comments.thread, or export.items.",
  scopes: ["read"],
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: true,
  },
  ...workflowHandlers(readWorkflowInputSchema, executeWorkflow),
  outputSchema: z.looseObject({}),
};
