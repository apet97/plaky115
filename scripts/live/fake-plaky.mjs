// Test fixture: an in-memory model of the Plaky endpoints that the mutation sweep touches.
// It never performs network I/O and rejects every route it does not model.

const DEFAULT_FIELDS = [
  { key: "status-1", title: "Status", type: "STATUS" },
  { key: "text-1", title: "Notes", type: "STRING" },
  { key: "number-1", title: "Estimate", type: "NUMBER" },
];

export function createFakePlaky({ spaceId = "1", boardId = "2", fields = DEFAULT_FIELDS, fault } = {}) {
  const prefix = `/v1/public/spaces/${spaceId}/boards/${boardId}`;
  const space = { id: Number(spaceId), title: "Fake space" };
  const board = { id: Number(boardId), title: "Fake board", fields, groups: [] };
  const items = new Map();
  const groups = new Map();
  const deletedGroups = new Set();
  const requests = [];
  let nextId = 1000;

  const json = (body, status = 200) => ({ status, body });
  const empty = () => ({ status: 200 });
  const notFound = (label) => json({ errorLabel: label, status: 404 }, 404);
  const page = (records, query) => {
    const size = Number(query.get("pageSize") ?? 20);
    const start = (Number(query.get("page") ?? 1) - 1) * size;
    return json({ data: records.slice(start, start + size), hasMore: start + size < records.length });
  };
  // A fault is scoped to one surface through the run-owned item title: <marker><surface>...
  const faulty = (name, item) => fault?.name === name
    && (fault.surface === undefined || new RegExp(`^smoke:plaky115:[0-9a-f-]{36}:${fault.surface}`).test(item.title));
  const itemView = (item) => ({
    id: item.id, title: item.title, group: item.group, fields: item.fields.map(field => ({ ...field })),
  });
  const fieldOf = (item, name) => item.fields.find(field => field.key === name || field.title === name);

  function handle({ method, path, query = new URLSearchParams(), body, fileName }) {
    requests.push({ method, path });
    if (method === "GET" && path === "/v1/public/spaces") return page([space], query);
    if (method === "GET" && path === `/v1/public/spaces/${spaceId}`) return json({ ...space, boards: [{ ...board }] });
    if (method === "GET" && path === `/v1/public/spaces/${spaceId}/boards`) return page([board], query);
    if (method === "GET" && path === "/v1/public/teams") return page([], query);
    if (method === "GET" && path === "/v1/public/users") return page([{ id: 7, email: "fake@example.invalid" }], query);
    if (method === "GET" && path === "/v1/public/users/me") return json({ id: 7, email: "fake@example.invalid" });
    if (!path.startsWith(prefix)) throw new Error(`fake Plaky does not model ${method} ${path}`);
    const [family, id, child, childId, leaf] = path.slice(prefix.length).split("/").filter(Boolean);

    if (family === undefined && method === "GET") return json(board);
    if (family === "item-groups") return handleGroup(method, id, child, query, body);
    if (family !== "items") throw new Error(`fake Plaky does not model ${method} ${path}`);
    if (id === undefined) {
      if (method === "GET") {
        const listed = [...items.values()].map(item => {
          const view = itemView(item);
          if (faulty("list-without-fields", item)) delete view.fields;
          return view;
        });
        return page(listed, query);
      }
      if (method === "POST") {
        const item = {
          id: nextId++, title: body.title, group: null, comments: new Map(), files: new Map(), users: [7], teams: [],
          fields: fields.map(field => ({ key: field.key, title: field.title, type: field.type, value: null })),
        };
        items.set(String(item.id), item);
        return json(itemView(item), 201);
      }
    }
    const item = items.get(String(id));
    if (!item) return notFound("ITEM_NOT_FOUND");
    if (child === undefined) {
      if (method === "GET") return json(itemView(item));
      if (method === "DELETE") { items.delete(String(id)); return empty(); }
    }
    if (child === "group" && method === "PATCH") {
      item.group = Number(body.itemGroupId);
      return json(itemView(item));
    }
    if (child === "subscriptions") {
      if (method === "GET") return json({ users: item.users.map(user => ({ id: user })), teams: item.teams.map(team => ({ id: team })) });
      if (method === "PUT") { item.users = body.userIds; item.teams = body.teamIds; return empty(); }
    }
    if (child === "fields" && method === "PATCH") {
      if (childId !== undefined) {
        const field = fieldOf(item, decodeURIComponent(childId));
        if (!field) return json({ errorCode: 40010003, errorLabel: "UNKNOWN_ATTRIBUTE", status: 400 }, 400);
        const before = itemView(item);
        if (!faulty("field-update-ignored", item)) field.value = body.value ?? null;
        return json(faulty("field-update-unreported", item) ? before : itemView(item));
      }
      const unknown = Object.keys(body).some(name => !fieldOf(item, name));
      if (!unknown || faulty("rejected-update-applied", item)) {
        for (const [name, value] of Object.entries(body)) if (fieldOf(item, name)) fieldOf(item, name).value = value;
      }
      if (unknown) return json({ errorCode: 40010003, errorLabel: "UNKNOWN_ATTRIBUTE", message: "Unknown attribute", status: 400 }, 400);
      return json(itemView(item));
    }
    if (child === "comments") return handleComment(item, method, childId, leaf, body);
    if (child === "files") return handleFile(item, method, childId, leaf, body, fileName);
    throw new Error(`fake Plaky does not model ${method} ${path}`);
  }

  function handleGroup(method, id, child, query, body) {
    if (id === undefined && method === "GET") return page([...groups.values()], query);
    if (id === undefined && method === "POST") {
      const group = { id: nextId++, title: body.title, color: body.color, ranking: body.ranking, archived: false };
      groups.set(String(group.id), group);
      return json(group, 201);
    }
    const group = groups.get(String(id));
    if (!group) {
      if (method === "DELETE" && deletedGroups.has(String(id))) return json({ errorLabel: "ITEM_GROUP_ALREADY_DELETED", status: 400 }, 400);
      return notFound("ITEM_GROUP_NOT_FOUND");
    }
    if (child === "archive" && method === "PUT") { group.archived = true; return empty(); }
    if (child === undefined && method === "GET") return json(group);
    if (child === undefined && method === "PUT") return json(Object.assign(group, body));
    if (child === undefined && method === "DELETE") {
      groups.delete(String(id));
      deletedGroups.add(String(id));
      for (const [itemId, item] of items) if (item.group === group.id) items.delete(itemId);
      return empty();
    }
    throw new Error(`fake Plaky does not model ${method} item-groups/${id}/${child}`);
  }

  function handleComment(item, method, id, leaf, body) {
    if (id === undefined && method === "GET") return json([...item.comments.values()]);
    if (id === undefined && method === "POST") {
      const comment = {
        id: nextId++, content: body.text, createdAt: new Date().toISOString(), createdBy: 7,
        deleted: false, pinned: false, reactions: [], replies: [], updatedAt: null,
      };
      item.comments.set(String(comment.id), comment);
      return json(comment);
    }
    const comment = item.comments.get(String(id));
    if (!comment) return notFound("ITEM_COMMENT_NOT_FOUND");
    if (leaf === "reactions" && method === "PUT") {
      if (!faulty("reactions-not-cleared", item) || body.reactions.length > 0) {
        comment.reactionMap = Object.fromEntries(body.reactions.map(reaction => [
          reaction.value, [{ createdById: 7, createdAt: new Date().toISOString() }],
        ]));
      }
      return json({ reactions: comment.reactionMap });
    }
    if (leaf === undefined && method === "PUT") {
      if (!faulty("comment-update-ignored", item)) {
        comment.content = body.text;
        if (!faulty("comment-updated-at-missing", item)) comment.updatedAt = new Date().toISOString();
      }
      return json(comment);
    }
    if (leaf === undefined && method === "DELETE") {
      if (!faulty("comment-delete-ignored", item)) item.comments.delete(String(id));
      return faulty("comment-delete-body", item) ? json({ deleted: true }) : empty();
    }
    throw new Error(`fake Plaky does not model ${method} comments/${id}/${leaf}`);
  }

  function handleFile(item, method, id, leaf, body, fileName) {
    if (id === undefined && method === "GET") return json([...item.files.values()]);
    if (id === undefined && method === "POST") {
      const file = { id: nextId++, name: fileName, description: null, size: 1 };
      item.files.set(String(file.id), file);
      return json(file, 201);
    }
    const file = item.files.get(String(id));
    if (!file) return notFound("ITEM_FILE_NOT_FOUND");
    if (leaf === "download" && method === "GET") return json({ url: "https://files.example.invalid/download", expiresInSeconds: 60 });
    if (leaf === undefined && method === "GET") return json(file);
    if (leaf === undefined && method === "PUT") return json(Object.assign(file, body));
    if (leaf === undefined && method === "DELETE") { item.files.delete(String(id)); return empty(); }
    throw new Error(`fake Plaky does not model ${method} files/${id}/${leaf}`);
  }

  async function fetch(input, init = {}) {
    const request = input instanceof Request ? input : undefined;
    const url = new URL(request ? request.url : input);
    const method = String(init.method ?? request?.method ?? "GET").toUpperCase();
    let payload = init.body;
    if (payload === undefined && request && method !== "GET") {
      payload = /multipart\/form-data/.test(request.headers.get("content-type") ?? "") ? await request.formData() : await request.text();
    }
    const upload = payload instanceof FormData ? payload.get("file") : undefined;
    const body = typeof payload === "string" && payload !== "" ? JSON.parse(payload) : undefined;
    const result = handle({ method, path: url.pathname, query: url.searchParams, body, fileName: upload?.name });
    return result.body === undefined
      ? new Response(null, { status: result.status })
      : Response.json(result.body, { status: result.status });
  }

  return { handle, fetch, requests };
}
