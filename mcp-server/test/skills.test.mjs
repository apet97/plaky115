import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { SkillsClient } from "@modelcontextprotocol/client/ext/skills";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { buildServer } from "../esm/server/index.js";

const manifests = {
  "plaky-safe-mutations": {
    description: "Plan Plaky writes against exact targets and reconcile mutation receipts.",
    reference: "references/receipts.md",
    digests: ["3d54e1ed9d6cfa965a3708b65a80a124ddb7765b4ca90db25a6341e9e95fe243", "d70d0f45226c0b3e9e4d21427f5f1ec41f42baa81154854589f8c86c51f6ed29"],
  },
  "plaky-workspace-discovery": {
    description: "Locate Plaky records and resume bounded read-only searches and exports.",
    reference: "references/workflows.md",
    digests: ["0cd8ef3eea49ee515a8183da82cbd278dec7db431e8a10cd54722aef25e3476e", "934463e1f19aa02606d77946d3955619583fa01afd3652df789295756318a794"],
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
    const reference = await skills.read(skill, spec.reference);
    for (const [i, file] of [manifest, reference].entries()) {
      assert.equal(file.verified, true);
      assert.equal(createHash("sha256").update(file.text).digest("hex"), spec.digests[i]);
    }
    await assert.rejects(skills.read(skill, "references/unknown.md"), { name: "SkillVerificationError", reason: "unlisted" });
  }
  await assert.rejects(skills.get("skill://plaky115/unknown/SKILL.md"), /unknown|not found/i);
});
