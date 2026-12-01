import { PlakyClient, describeFields, fieldValues, statusField, stringField } from "plaky115";
import { clientOptions, requireIds } from "./env.mjs";

const { PLAKY115_SPACE_ID: spaceId, PLAKY115_BOARD_ID: boardId } = requireIds(
  "PLAKY115_SPACE_ID",
  "PLAKY115_BOARD_ID",
);

const client = new PlakyClient(clientOptions());

const fields = describeFields(await client.boards.get({ spaceId, boardId }));
for (const { key, name, type, writable, example } of fields) {
  console.log(key, name, type, writable ? JSON.stringify(example) : "read-only");
}

const status = fields.find((field) => field.type === "STATUS");
const option = status?.options?.find(({ title }) => title !== "");
const text = fields.find((field) => field.type === "STRING");

const body = {
  title: "smoke: example item",
  ...(process.env.PLAKY115_SUBSCRIBED_USER_ID ? { subscribedUserIds: [process.env.PLAKY115_SUBSCRIBED_USER_ID] } : {}),
  ...(process.env.PLAKY115_SUBSCRIBED_TEAM_ID ? { subscribedTeamIds: [process.env.PLAKY115_SUBSCRIBED_TEAM_ID] } : {}),
  fields: fieldValues({
    ...(status && option ? { [status.key]: statusField(option.title) } : {}),
    ...(text ? { [text.key]: stringField("created by examples/sdk/03-fields-and-create.mjs") } : {}),
  }),
};

const plan = await client.items.create({ spaceId, boardId, body, dryRun: true });
console.log("dry-run plan:", JSON.stringify(plan, null, 2));

if (process.env.CREATE === "1") {
  const created = await client.items.create({ spaceId, boardId, body });
  console.log("created item id:", created.id);
}
