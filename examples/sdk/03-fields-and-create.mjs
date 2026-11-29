import { PlakyClient, fieldValues, statusField, stringField } from "plaky115";
import { clientOptions, requireIds } from "./env.mjs";

const { PLAKY115_SPACE_ID: spaceId, PLAKY115_BOARD_ID: boardId } = requireIds(
  "PLAKY115_SPACE_ID",
  "PLAKY115_BOARD_ID",
);

const client = new PlakyClient(clientOptions());

const body = {
  title: "smoke: example item",
  ...(process.env.PLAKY115_SUBSCRIBED_USER_ID ? { subscribedUserIds: [process.env.PLAKY115_SUBSCRIBED_USER_ID] } : {}),
  ...(process.env.PLAKY115_SUBSCRIBED_TEAM_ID ? { subscribedTeamIds: [process.env.PLAKY115_SUBSCRIBED_TEAM_ID] } : {}),
  fields: fieldValues({
    Status: statusField("Done"),
    Notes: stringField("created by examples/sdk/03-fields-and-create.mjs"),
  }),
};

const plan = await client.items.create({ spaceId, boardId, body, dryRun: true });
console.log("dry-run plan:", JSON.stringify(plan, null, 2));

if (process.env.CREATE === "1") {
  const created = await client.items.create({ spaceId, boardId, body });
  console.log("created item id:", created.id);
}
