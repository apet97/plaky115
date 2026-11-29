import { readFile } from "node:fs/promises";

export async function importMcpModule(packageName, subpath = ".") {
  const directory = new URL(`../../mcp-server/node_modules/@modelcontextprotocol/${packageName}/`, import.meta.url);
  const manifest = JSON.parse(await readFile(new URL("package.json", directory), "utf8"));
  return import(new URL(manifest.exports[subpath].import.default, directory));
}

export async function connectMcpServer(server, name) {
  const [{ Client, InMemoryTransport }, { serveStdio }] = await Promise.all([
    importMcpModule("client"), importMcpModule("server", "./stdio"),
  ]);
  const client = new Client({ name, version: "1" }, { versionNegotiation: { mode: { pin: "2026-07-28" } } });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const handle = serveStdio(() => server, { transport: serverTransport, legacy: "reject" });
  try {
    await client.connect(clientTransport);
    return { client, handle };
  } catch (error) {
    await handle.close();
    throw error;
  }
}
