export type WorkflowScope = "read" | "write" | "destructive";

export type WorkflowSchemaKey =
  | "itemsGetSubscriptions"
  | "itemsMoveToGroup"
  | "itemsOverrideSubscriptions"
  | "itemsBulkUpdate"
  | "workspaceMap"
  | "boardsDescribe"
  | "itemsGet"
  | "itemsSearch"
  | "commentsThread"
  | "exportItems"
  | "itemsCreate"
  | "itemsUpdateFields"
  | "commentsAdd"
  | "itemGroupsCreate"
  | "itemGroupsUpdate"
  | "itemFilesUpload"
  | "itemFilesUpdate";

export type WorkflowDefinition = {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly scopes: readonly WorkflowScope[];
  readonly mutation: boolean;
  readonly destructive: boolean;
  readonly openWorld: boolean;
  readonly schemaKey: WorkflowSchemaKey;
  readonly docsText: string;
};

export const workflowRegistry = [
  {
    id: "workspace.map",
    title: "Map Plaky workspace",
    description: "Discover spaces and boards before calling item workflows.",
    scopes: ["read"],
    mutation: false,
    destructive: false,
    openWorld: true,
    schemaKey: "workspaceMap",
    docsText: "Returns a bounded compact workspace tree with space and board identifiers, titles, and counts.",
  },
  {
    id: "boards.describe",
    title: "Describe a Plaky board",
    description: "Read the groups of one board, and for each field its key, type, options and what a write accepts.",
    scopes: ["read"],
    mutation: false,
    destructive: false,
    openWorld: true,
    schemaKey: "boardsDescribe",
    docsText: "Read it before items.create or items.updateFields. Each field states writable, nullable, input, example and, for a status or tag, its options.",
  },
  {
    id: "items.search",
    title: "Search Plaky items",
    description: "Search item titles and field values with exact continuation metadata.",
    scopes: ["read"],
    mutation: false,
    destructive: false,
    openWorld: true,
    schemaKey: "itemsSearch",
    docsText: "Scans a bounded item window and reports matches, completeness, and a resumable page/index cursor.",
  },
  {
    id: "items.get",
    title: "Read a Plaky item",
    description: "Read one item with its group, its field values and the labels of its options.",
    scopes: ["read"],
    mutation: false,
    destructive: false,
    openWorld: true,
    schemaKey: "itemsGet",
    docsText: "Read an item back with it after a write, because write results do not show stored field values.",
  },
  {
    id: "comments.thread",
    title: "Read an item comment thread",
    description: "Read a bounded comment thread for one item.",
    scopes: ["read"],
    mutation: false,
    destructive: false,
    openWorld: true,
    schemaKey: "commentsThread",
    docsText: "Returns compact comment records for the selected item.",
  },
  {
    id: "export.items",
    title: "Export Plaky items",
    description: "Return one bounded JSONL or CSV item export chunk.",
    scopes: ["read"],
    mutation: false,
    destructive: false,
    openWorld: true,
    schemaKey: "exportItems",
    docsText: "Exports one bounded chunk with UTF-8 byte counts and an exact continuation cursor when more items remain.",
  },
  {
    id: "items.create",
    title: "Create a Plaky item",
    description: "Create an item after exact target and body validation; dry-run is the default.",
    scopes: ["read", "write"],
    mutation: true,
    destructive: false,
    openWorld: true,
    schemaKey: "itemsCreate",
    docsText: "Creates one item or returns a validated dry-run plan without writing.",
  },
  {
    id: "items.updateFields",
    title: "Update Plaky item fields",
    description: "Update field values on one or more items with durable per-item receipts.",
    scopes: ["read", "write"],
    mutation: true,
    destructive: false,
    openWorld: true,
    schemaKey: "itemsUpdateFields",
    docsText: "Updates item fields at most once per item and retains completed receipts on partial failure.",
  },
  {
    id: "comments.add",
    title: "Add a Plaky comment",
    description: "Append one comment after exact target and body validation; dry-run is the default.",
    scopes: ["read", "write"],
    mutation: true,
    destructive: false,
    openWorld: true,
    schemaKey: "commentsAdd",
    docsText: "Adds one comment or returns a validated dry-run plan without writing.",
  },
  {
    id: "itemGroups.create",
    title: "Create a Plaky item group",
    description: "Create an item group with required title and color; dry-run is the default.",
    scopes: ["read", "write"],
    mutation: true,
    destructive: false,
    openWorld: true,
    schemaKey: "itemGroupsCreate",
    docsText: "Creates one item group with local required-field validation.",
  },
  {
    id: "itemGroups.update",
    title: "Update a Plaky item group",
    description: "Update an item group with required title, ranking, and color; dry-run is the default.",
    scopes: ["read", "write"],
    mutation: true,
    destructive: false,
    openWorld: true,
    schemaKey: "itemGroupsUpdate",
    docsText: "Updates one item group only after all required fields are validated locally.",
  },
  {
    id: "itemFiles.upload",
    title: "Upload a Plaky item file",
    description: "Upload one canonical base64 file after bounded metadata and content validation; dry-run is the default.",
    scopes: ["read", "write"],
    mutation: true,
    destructive: false,
    openWorld: true,
    schemaKey: "itemFilesUpload",
    docsText: "Uploads one in-memory file; local paths are never accepted by the MCP surface.",
  },
  {
    id: "itemFiles.update",
    title: "Update a Plaky item file",
    description: "Update one item-file name or description after exact target validation; dry-run is the default.",
    scopes: ["read", "write"],
    mutation: true,
    destructive: false,
    openWorld: true,
    schemaKey: "itemFilesUpdate",
    docsText: "Updates one item-file record or returns a validated dry-run plan without writing.",
  },
  {
    id: "items.getSubscriptions",
    title: "List item subscribers",
    description: "Read the short user and team records subscribed to one item.",
    scopes: ["read"],
    mutation: false,
    destructive: false,
    openWorld: true,
    schemaKey: "itemsGetSubscriptions",
    docsText: "Returns users and teams.",
  },
  {
    id: "items.moveToGroup",
    title: "Move an item to a group",
    description: "Append one item to the end of a destination group on the same board.",
    scopes: ["read", "write"],
    mutation: true,
    destructive: false,
    openWorld: true,
    schemaKey: "itemsMoveToGroup",
    docsText: "The receipt identifies the item and destination group.",
  },
  {
    id: "items.overrideSubscriptions",
    title: "Replace item subscribers",
    description: "Replace both subscriber sets. Empty user and team arrays clear all subscribers.",
    scopes: ["read", "write", "destructive"],
    mutation: true,
    destructive: true,
    openWorld: true,
    schemaKey: "itemsOverrideSubscriptions",
    docsText: "The plan lists additions and removals before replacement.",
  },
  {
    id: "items.bulkUpdate",
    title: "Bulk update item fields",
    description: "Apply up to 100 field updates with one write per distinct item.",
    scopes: ["read", "write"],
    mutation: true,
    destructive: false,
    openWorld: true,
    schemaKey: "itemsBulkUpdate",
    docsText: "Each dispatched update has a separate receipt.",
  },
] as const satisfies readonly WorkflowDefinition[];

export type WorkflowId = (typeof workflowRegistry)[number]["id"];

export function workflowDefinition(id: WorkflowId): WorkflowDefinition {
  const definition = workflowRegistry.find((candidate) => candidate.id === id);
  if (definition === undefined) throw new Error(`Unknown curated workflow ${id}`);
  return definition;
}
