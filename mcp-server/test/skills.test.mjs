import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { SkillsClient } from "@modelcontextprotocol/client/ext/skills";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { z } from "zod";
import { MAX_UPLOAD_BYTES_HARD_CEILING } from "../esm/runtime/upload.js";
import { buildServer, DEFAULT_MCP_HTTP_MAX_BODY_BYTES } from "../esm/server/index.js";
import { rawTools } from "../esm/tools/raw/index.js";
import { WORKFLOW_IDS } from "../esm/tools/curated/workflow-schemas.js";
import { workflowRegistry } from "../esm/tools/curated/workflow-registry.js";

const manifests = {
  "plaky-safe-mutations": {
    description: "Plan Plaky writes against exact targets and reconcile mutation receipts.",
    reference: "references/receipts.md",
    digests: ["99b1598bae010df274faede42b98d88316124978443a07e5c9721dfa794f26f3","d70d0f45226c0b3e9e4d21427f5f1ec41f42baa81154854589f8c86c51f6ed29"],
  },
  "plaky-workspace-discovery": {
    description: "Locate Plaky records and resume bounded read-only searches and exports.",
    reference: "references/workflows.md",
    digests: ["285eef604e18846c4100baa76c4077120242c837c9e004e327e9abc73914e839", "934463e1f19aa02606d77946d3955619583fa01afd3652df789295756318a794"],
  },
};

test("SEP-2640 serves both manifests and their verified reference files", async t => {
  const client = new Client({ name: "skills-test", version: "1" }, { versionNegotiation: { mode: { pin: "2026-07-28" } } });
  const skills = new SkillsClient(client);
  const [local, remote] = InMemoryTransport.createLinkedPair();
  const server = serveStdio(() => buildServer({ mode: "curated", scopes: ["read"], apiKey: "fixture" }).server,
    { legacy: "reject", transport: remote });
  t.after(async () => { await client.close(); await server.close(); });
  await client.connect(local);
  assert.equal(skills.supported, true);
  const listing = await skills.list();
  assert.equal(listing.ttlMs, 300_000);
  assert.equal(listing.cacheScope, "public");
  assert.deepEqual(listing.skills.map(entry => entry.frontmatter.name).sort(), Object.keys(manifests));
  for (const skill of listing.skills) {
    const name = skill.frontmatter.name;
    const spec = manifests[name];
    assert.equal(skill.uri, `skill://plaky115/${name}/SKILL.md`);
    assert.deepEqual(await skills.get(skill.uri), { skill, ttlMs: 300_000, cacheScope: "public" });
    const manifest = await skills.read(skill);
    assert.deepEqual(manifest.frontmatter, { name, description: spec.description });
    // Both skills say that results are compact and how to get the payload back.
    assert.match(manifest.text, /compact by default/i, name);
    assert.match(manifest.text, /includeRaw: true/, name);
    if (name === "plaky-workspace-discovery") assert.match(manifest.text, /rawOmitted: true[^.]*\. Retry a list with a smaller pageSize/);
    const reference = await skills.read(skill, spec.reference);
    for (const [i, file] of [manifest, reference].entries()) {
      assert.equal(file.verified, true);
      assert.equal(createHash("sha256").update(file.text).digest("hex"), spec.digests[i]);
    }
    await assert.rejects(skills.read(skill, "references/unknown.md"), { name: "SkillVerificationError", reason: "unlisted" });
  }
  await assert.rejects(skills.get("skill://plaky115/unknown/SKILL.md"), /unknown|not found/i);
});

test("skills are served only with the curated tools they name and agree with scopes and limits", async t => {
  const served = {};
  const every = ["read", "write", "destructive"];
  for (const [mode, scopes, unmounted] of [
    ["curated", every, []], ["all", every, []], ["generated", every, []],
    ["curated", ["read"], ["plaky_execute_mutation_workflow"]],
  ]) {
    const client = new Client({ name: "skills-test", version: "1" }, { versionNegotiation: { mode: { pin: "2026-07-28" } } });
    const skills = new SkillsClient(client);
    const [local, remote] = InMemoryTransport.createLinkedPair();
    const server = serveStdio(() => buildServer({ mode, scopes, apiKey: "fixture" }).server,
      { legacy: "reject", transport: remote });
    t.after(async () => { await client.close(); await server.close(); });
    await client.connect(local);
    assert.equal(skills.supported, mode !== "generated", mode);
    if (!skills.supported) continue;
    const mounted = new Set((await client.listTools()).tools.map(tool => tool.name));
    served[mode] = "";
    for (const skill of (await skills.list()).skills) {
      const name = skill.frontmatter.name;
      served[mode] += (await skills.read(skill)).text + (await skills.read(skill, manifests[name].reference)).text;
    }
    const named = [...new Set(served[mode].match(/\bplaky_[a-z_]+\b/g))];
    assert.ok(named.length >= 6);
    assert.deepEqual(named.filter(tool => !mounted.has(tool)), unmounted, `${mode} ${scopes}`);
  }
  const text = served.curated;
  assert.equal(served.all, text);

  const workflows = text.match(/\b(?:workspace|items|comments|export|itemGroups|itemFiles)\.[A-Za-z]+\b/g);
  assert.ok(workflows.length >= 6);
  for (const id of workflows) assert.ok(WORKFLOW_IDS.includes(id), id);
  assert.match(text, /Ordinary curated mutations require read and write\. Replacing subscribers with items\.overrideSubscriptions also requires destructive\./);
  for (const workflow of workflowRegistry.filter(candidate => candidate.mutation)) {
    assert.deepEqual(workflow.scopes, workflow.id === "items.overrideSubscriptions" ? ["read", "write", "destructive"] : ["read", "write"]);
  }
  assert.match(text, /Archive and delete exist only as raw tools in generated or all mode and require write and destructive scopes\./);
  const destructive = rawTools.filter(tool => tool.scopes.includes("destructive"));
  assert.ok(destructive.filter(tool => /_(?:archive|delete)_/.test(tool.name)).length >= 5);
  for (const tool of destructive) {
    assert.deepEqual(tool.scopes, ["write", "destructive"], tool.name);
    assert.equal(tool.annotations.destructiveHint, true, tool.name);
  }

  const expand = z.toJSONSchema(rawTools.find(tool => tool.name === "plaky_list_items").inputSchema, { io: "input" }).properties.expand.items.enum;
  assert.ok(text.includes(`ItemExpand accepts ${expand.slice(0, -1).join(", ")} and ${expand.at(-1)}.`));
  assert.ok(text.includes(`The decoded upload ceiling is ${MAX_UPLOAD_BYTES_HARD_CEILING / 2 ** 20} MiB`));
  assert.ok(text.includes(`request body limit, ${DEFAULT_MCP_HTTP_MAX_BODY_BYTES / 2 ** 20} MiB by default`));
});
