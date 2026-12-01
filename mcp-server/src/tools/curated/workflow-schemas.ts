import { z } from "zod";
import { boundedArray } from "../../runtime/bounded-array.js";
import { refuseInexactJson } from "../../runtime/exact-json.js";
import { int64Id } from "../../runtime/ids.js";
import { workflowRegistry, type WorkflowId as RegistryWorkflowId } from "./workflow-registry.js";

function nonEmptyWorkflowIds<T extends RegistryWorkflowId>(ids: T[]): [T, ...T[]] {
  if (ids.length === 0) throw new Error("curated workflow registry must not be empty");
  return ids as [T, ...T[]];
}

export const READ_WORKFLOW_IDS = nonEmptyWorkflowIds(workflowRegistry.filter((workflow) => !workflow.mutation).map((workflow) => workflow.id));
export const MUTATION_WORKFLOW_IDS = nonEmptyWorkflowIds(workflowRegistry.filter((workflow) => workflow.mutation).map((workflow) => workflow.id));
export const WORKFLOW_IDS = nonEmptyWorkflowIds(workflowRegistry.map((workflow) => workflow.id));

type ReadWorkflowDefinition = Extract<(typeof workflowRegistry)[number], { mutation: false }>;
type MutationWorkflowDefinition = Extract<(typeof workflowRegistry)[number], { mutation: true }>;
export type ReadWorkflowId = ReadWorkflowDefinition["id"];
export type MutationWorkflowId = MutationWorkflowDefinition["id"];
export type WorkflowId = RegistryWorkflowId;

const titleRef = z.string().min(1).regex(/^(?!\d+$)/, "numeric identifiers must be canonical signed int64 values");
const selectorObject = z.strictObject({
  id: int64Id.optional(),
  title: z.string().min(1).optional(),
  name: z.string().min(1).optional(),
  email: z.string().min(1).optional(),
}).superRefine((value, ctx) => {
  if (value.id === undefined && value.title === undefined && value.name === undefined && value.email === undefined) {
    ctx.addIssue({ code: "custom", message: "selector must include id, title, name, or email" });
  }
  const labels = [value.title === undefined ? undefined : "title", value.name === undefined ? undefined : "name", value.email === undefined ? undefined : "email"];
  const present = labels.filter((label): label is string => label !== undefined);
  if (present.length > 1) ctx.addIssue({ code: "custom", message: `selector fields conflict: ${present.join(", ")}` });
});
const entityRefSchema = z.union([int64Id, titleRef, selectorObject])
  .meta({ id: "ref", description: "Exact numeric ID, text reference, or field-specific selector." });

export type EntityName = "space" | "board" | "item" | "itemGroup" | "itemFile";

function entityInput<T extends z.ZodRawShape>(required: readonly EntityName[], shape: T) {
  const refs: Record<string, z.ZodType> = {};
  for (const name of required) {
    const label = name === "itemGroup" ? "Item Group" : name === "itemFile" ? "Item file" : name[0]!.toUpperCase() + name.slice(1);
    refs[name] = entityRefSchema.describe(`${label} ID or title (compatibility spelling).`).optional();
    refs[`${name}Id`] = entityRefSchema.describe(`${label} ID or title.`).optional();
  }
  return z.strictObject({
    ...refs,
    ...shape,
  }).superRefine((value, ctx) => {
    const selectors = value as Record<string, unknown>;
    for (const name of required) {
      if (selectors[name] === undefined && selectors[`${name}Id`] === undefined) {
        ctx.addIssue({ code: "custom", message: `missing required input "${name}Id" (or "${name}")` });
      }
      if (selectors[name] !== undefined && selectors[`${name}Id`] !== undefined && selectors[name] !== selectors[`${name}Id`]) {
        ctx.addIssue({ code: "custom", message: `conflicting inputs "${name}" and "${name}Id"` });
      }
    }
  }).meta({
    allOf: required.map(name => ({ anyOf: [{ required: [name] }, { required: [`${name}Id`] }] })),
  });
}

const workspaceMapInputSchema = z.strictObject({});
const cursorSchema = z.strictObject({
  page: z.number().int().positive(),
  index: z.number().int().nonnegative(),
}).meta({ id: "cursor", description: "Exact page and zero-based item index at which to continue." });
const itemSearchInputSchema = entityInput(["space", "board"], {
  query: z.string().describe("Item search query; empty matches every scanned item."),
  limit: z.number().int().positive().max(1000).describe("Maximum items to scan.").optional(),
  cursor: cursorSchema.optional(),
});
const subscriberIds = boundedArray(z.array(int64Id));
const subscriberSet = subscriberIds.transform(ids => [...new Set(ids)]);
const itemCreateBodySchema = z.strictObject({
  title: z.string().describe("Item title.").optional(),
  fields: z.record(z.string(), z.unknown()).describe("Item field values keyed by title or key.").optional(),
  groupId: int64Id.describe("Target item group ID.").optional(),
  groupTitle: z.string().describe("Target item group title.").optional(),
  subscribedUserIds: subscriberIds.describe("Initial user subscribers.").optional(),
  subscribedTeamIds: subscriberIds.describe("Initial team subscribers.").optional(),
  parentId: int64Id.describe("Parent item ID for a subitem.").optional(),
});
const itemCreateInputSchema = entityInput(["space", "board"], {
  body: itemCreateBodySchema.describe("Exact ItemCreateRequest body."),
});
const itemUpdateFieldsInputSchema = entityInput(["space", "board"], {
  updates: z.array(z.strictObject({
    itemId: entityRefSchema.describe("Item ID to update."),
    body: z.record(z.string(), z.unknown()).describe("Field update body keyed by field title or key."),
  })).min(1).max(100).describe("Up to 100 distinct item field updates."),
});
const commentAddInputSchema = entityInput(["space", "board", "item"], {
  text: z.string().min(1).describe("Non-empty comment text."),
});
const commentThreadInputSchema = entityInput(["space", "board", "item"], {
  limit: z.number().int().nonnegative().describe("Maximum comments to return.").optional(),
});
const exportItemsInputSchema = entityInput(["space", "board"], {
  csvSchema: boundedArray(z.array(z.strictObject({ name: z.string().min(1), key: z.string().optional() }))).optional(),
  format: z.enum(["jsonl", "csv"]).describe("Export format.").optional(),
  maxItems: z.number().int().positive().describe("Maximum items in one export chunk.").optional(),
  maxBytes: z.number().int().positive().describe("Maximum UTF-8 bytes in one export chunk, capped at 128 KiB.").optional(),
  cursor: cursorSchema.optional(),
});
const itemGroupBodyBase = {
  title: z.string().min(1).describe("Item Group title."),
  color: z.string().regex(/^#[0-9A-Fa-f]{6}$/).describe("RGB hexadecimal color."),
  ranking: z.string().min(1).describe("Lexicographical ranking value.").optional(),
};
const itemGroupCreateInputSchema = entityInput(["space", "board"], {
  body: z.strictObject(itemGroupBodyBase),
});
const itemGroupUpdateInputSchema = entityInput(["space", "board", "itemGroup"], {
  body: z.strictObject({ ...itemGroupBodyBase, ranking: z.string().min(1).describe("Lexicographical ranking value.") }),
});
const itemFileUploadInputSchema = entityInput(["space", "board", "item"], {
  sha256: z.string().regex(/^[a-f0-9]{64}$/).describe("SHA-256 digest from the upload plan. Reattach the original fileBase64 to execute.").optional(),
  fileBase64: z.string().describe("Canonical base64 content; omitted from dry-run receipts."),
  fileName: z.string().min(1).describe("File name."),
  contentType: z.string().describe("Optional media type.").optional(),
});
const itemFileUpdateInputSchema = entityInput(["space", "board", "item", "itemFile"], {
  body: z.strictObject({ name: z.string().min(1), description: z.string().optional() }),
});

const schemas = {
  "workspace.map": workspaceMapInputSchema,
  "boards.describe": entityInput(["space", "board"], {}),
  "items.search": itemSearchInputSchema,
  "items.get": entityInput(["space", "board", "item"], {}),
  "items.getSubscriptions": entityInput(["space", "board", "item"], {}),
  "comments.thread": commentThreadInputSchema,
  "export.items": exportItemsInputSchema,
  "items.create": itemCreateInputSchema,
  "items.updateFields": itemUpdateFieldsInputSchema,
  "items.bulkUpdate": itemUpdateFieldsInputSchema,
  "items.moveToGroup": entityInput(["space", "board", "item", "itemGroup"], {}),
  "items.overrideSubscriptions": entityInput(["space", "board", "item"], {
    userIds: subscriberSet.describe("Complete desired set of user IDs."),
    teamIds: subscriberSet.describe("Complete desired set of team IDs."),
  }),
  "comments.add": commentAddInputSchema,
  "itemGroups.create": itemGroupCreateInputSchema,
  "itemGroups.update": itemGroupUpdateInputSchema,
  "itemFiles.upload": itemFileUploadInputSchema,
  "itemFiles.update": itemFileUpdateInputSchema,
} satisfies Record<WorkflowId, z.ZodType>;

export type WorkflowArguments<T extends WorkflowId = WorkflowId> = {
  workflowId: T;
  input: Record<string, unknown>;
  dryRun?: boolean;
};

function workflowSchema<T extends WorkflowId>(ids: [T, ...T[]], execution = false) {
  const alternatives = ids.map((id) => {
    const { $schema, $defs, ...schema } = z.toJSONSchema(schemas[id], { io: "input" });
    return { $defs, schema: { ...schema, title: id } };
  });
  const input = z.unknown().meta({
    description: "Fields for the selected workflow. Each alternative is titled with its workflowId.",
    anyOf: alternatives.map(({ schema }) => schema),
  });
  return z.strictObject({
    workflowId: z.enum(ids).describe("Select the workflow to run or plan."),
    input: ids.some(id => id === "workspace.map") ? input.optional() : input,
    ...(execution ? { dryRun: z.boolean().describe("Preview unless explicitly false.").optional() } : {}),
  }).transform((args, ctx): WorkflowArguments<T> => {
    const fields = args.workflowId === "workspace.map" && args.input === undefined ? {} : args.input;
    if (!refuseInexactJson(fields, ctx, ["input"])) return z.NEVER;
    const parsed = schemas[args.workflowId].safeParse(fields);
    if (!parsed.success) {
      for (const issue of parsed.error.issues.slice(0, 8)) {
        ctx.addIssue({ code: "custom", path: ["input", ...issue.path], message: issue.message });
      }
      return z.NEVER;
    }
    return { workflowId: args.workflowId, input: parsed.data, ...(typeof args.dryRun === "boolean" ? { dryRun: args.dryRun } : {}) };
  }).meta({
    $defs: Object.assign({}, ...alternatives.map(({ $defs }) => $defs)),
    allOf: ids.map((id, index) => ({
      if: { properties: { workflowId: { const: id } } },
      then: {
        properties: { input: { $ref: `#/properties/input/anyOf/${index}` } },
        ...(id === "workspace.map" ? {} : { required: ["input"] }),
      },
    })),
  });
}

export const readWorkflowInputSchema = workflowSchema(READ_WORKFLOW_IDS);
export const mutationWorkflowInputSchema = workflowSchema(MUTATION_WORKFLOW_IDS, true);
export const mutationPlanInputSchema = workflowSchema(MUTATION_WORKFLOW_IDS);
