import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmod, mkdtemp, mkdir, readFile, readdir, rm, symlink, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createHash } from "node:crypto";
import { crc32 } from "node:zlib";

const root = fileURLToPath(new URL("..", import.meta.url));
const installer = join(root, "cli/scripts/install.sh");
const installerLimits = JSON.parse(await readFile(join(root, "scripts/installer-limits.json"), "utf8"));

test("Unix installer verifies the exact checksum before atomically replacing the binary", async () => {
  const fixture = await createFixture();
  try {
    const result = runInstaller(fixture);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(await readFile(join(fixture.install, "plaky115"), "utf8"), "new binary\n");
    assert.deepEqual(await readdir(fixture.install), ["plaky115"]);
  } finally { await rm(fixture.root, { recursive: true, force: true }); }
});

test("Unix installer preserves an existing binary on checksum mismatch", async () => {
  const fixture = await createFixture({ checksum: "0".repeat(64) });
  try {
    const result = runInstaller(fixture);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /checksum mismatch/i);
    assert.equal(await readFile(join(fixture.install, "plaky115"), "utf8"), "old binary\n");
  } finally { await rm(fixture.root, { recursive: true, force: true }); }
});

test("Unix installer rejects missing binaries, duplicate checksums, and archive traversal", async () => {
  for (const mode of ["missing", "duplicate", "traversal", "symlink"]) {
    const fixture = await createFixture({ mode });
    try {
      const result = runInstaller(fixture);
      assert.notEqual(result.status, 0, mode);
      assert.equal(await readFile(join(fixture.install, "plaky115"), "utf8"), "old binary\n");
    } finally { await rm(fixture.root, { recursive: true, force: true }); }
  }
});

test("Unix installer preserves the active binary and verified backup on replacement failure", async () => {
  const fixture = await createFixture();
  try {
    const result = runInstaller(fixture, { PLAKY115_INSTALL_TEST_FAIL_REPLACE: "1" });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /recovery backup preserved/);
    const backups = (await readdir(fixture.install)).filter(name => name.startsWith(".plaky115.backup.")).map(name => join(fixture.install, name));
    assert.equal(await readFile(join(fixture.install, "plaky115"), "utf8"), "old binary\n");
    assert.equal(backups.length, 1);
    assert.equal(await readFile(backups[0], "utf8"), "old binary\n");
  } finally { await rm(fixture.root, { recursive: true, force: true }); }
});

test("Unix replacement stays executable across interruption on either side of the rename", async () => {
  for (const when of ["before", "after"]) {
    const fixture = await createFixture();
    try {
      const shims = join(fixture.root, "shims");
      await mkdir(shims);
      const oldBackup = ".plaky115.backup.unrelated";
      await writeFile(join(fixture.install, oldBackup), "unrelated");
      await writeFile(join(shims, "mv"), `#!/bin/bash
set -eu
[[ "$1" == -f && "$2" == "$PLAKY115_INSTALL_DIR"/.plaky115.stage.* && "$3" == "$PLAKY115_INSTALL_DIR/plaky115" ]]
[[ -x "$2" && -x "$3" && "$(cat "$2")" == "new binary" && "$(cat "$3")" == "old binary" ]]
if [[ "$INTERRUPT_AT" == after ]]; then /bin/mv "$@"; fi
kill -TERM "$PPID"
`, { mode: 0o755 });
      const result = runInstaller(fixture, { PATH: shims + ":" + process.env.PATH, INTERRUPT_AT: when });
      assert.equal(result.status, 143, result.stderr);
      assert.equal(await readFile(join(fixture.install, "plaky115"), "utf8"), when === "before" ? "old binary\n" : "new binary\n");
      const files = await readdir(fixture.install);
      assert(!files.some(name => name.startsWith(".plaky115.stage.")));
      assert.equal(await readFile(join(fixture.install, oldBackup), "utf8"), "unrelated");
      const backups = files.filter(name => name.startsWith(".plaky115.backup.") && name !== oldBackup);
      assert.equal(backups.length, 1);
      assert.equal(await readFile(join(fixture.install, backups[0]), "utf8"), "old binary\n");
    } finally { await rm(fixture.root, { recursive: true, force: true }); }
  }
});

test("Unix wget fallback stops a size-unknown metadata stream at the byte limit", async () => {
  const fixture = await createFixture();
  try {
    const bin = join(fixture.root, "path-with-only-wget");
    await mkdir(bin);
    for (const tool of ["uname", "head", "mktemp", "rm", "wc", "tr"]) {
      const path = execFileSync("/bin/sh", ["-c", `command -v ${tool}`], { encoding: "utf8" }).trim();
      await symlink(path, join(bin, tool));
    }
    const finished = join(fixture.root, "finished");
    await writeFile(join(bin, "wget"), `#!/bin/bash
set -eu
[[ " $* " == *" --output-document=- "* ]]
/usr/bin/head -c 8388608 /dev/zero
echo done > "$FINISHED"
`, { mode: 0o755 });
    const result = runInstaller(fixture, { PATH: bin, PLAKY115_VERSION: "latest", FINISHED: finished });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /exceeds the size limit/);
    await assert.rejects(readFile(finished), { code: "ENOENT" });
    assert.equal(await readFile(join(fixture.install, "plaky115"), "utf8"), "old binary\n");
  } finally { await rm(fixture.root, { recursive: true, force: true }); }
});

test("Unix installer rejects a compressed oversized member before extraction", async () => {
  const fixture = await createFixture({ mode: "oversized-entry" });
  try {
    const result = runInstaller(fixture);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /oversized/);
    assert.deepEqual(await readdir(fixture.install), ["plaky115"]);
    assert.equal(await readFile(join(fixture.install, "plaky115"), "utf8"), "old binary\n");
  } finally { await rm(fixture.root, { recursive: true, force: true }); }
});

test("PowerShell replacement preserves a recoverable executable and reports only existing backups", async t => {
  const probe = spawnSync("pwsh", ["-NoProfile", "-Command", "exit 0"]);
  if (probe.error?.code === "ENOENT") return t.skip("pwsh unavailable");
  assert.equal(probe.status, 0);
  const dir = await mkdtemp(join(tmpdir(), "plaky115-ps-installer-test-"));
  try {
    const version = "v0.2.1";
    const release = join(dir, version);
    const install = join(dir, "install");
    const target = join(install, "plaky115.exe");
    await mkdir(release);
    await mkdir(install);
    const name = "plaky115_Windows_x86_64.zip";
    const archive = join(release, name);
    execFileSync("python3", ["-c", "import sys, zipfile; z=zipfile.ZipFile(sys.argv[1],'w'); z.writestr('plaky115.exe', b'new'); z.close()", archive]);
    const digest = createHash("sha256").update(await readFile(archive)).digest("hex");
    await writeFile(join(release, "checksums.txt"), digest + "  " + name + "\n");
    const run = (extra = {}, setup = "") => spawnSync("pwsh", ["-NoProfile", "-Command", [
      setup,
      "try { & $env:INSTALLER_SCRIPT } catch { [Console]::Error.WriteLine($_.Exception.Message); exit 1 }",
    ].join("\n")], {
      encoding: "utf8",
      env: { ...process.env, INSTALLER_SCRIPT: join(root, "cli/scripts/install.ps1"), PROCESSOR_ARCHITECTURE: "AMD64", PLAKY115_INSTALL_TESTING: "1", PLAKY115_VERSION: version,
        PLAKY115_INSTALL_DIR: install, PLAKY115_INSTALL_TEST_BASE_URL: pathToFileURL(dir).href, ...extra },
    });
    const fail = { PLAKY115_INSTALL_TEST_FAIL_REPLACE: "1" };
    const fresh = run(fail);
    assert.notEqual(fresh.status, 0);
    assert.doesNotMatch(fresh.stderr, /backup preserved/);
    assert.deepEqual(await readdir(install), []);
    await writeFile(target, "old");
    const rollback = run(fail);
    assert.notEqual(rollback.status, 0);
    assert.match(rollback.stderr, /simulated atomic replacement failure/);
    assert.doesNotMatch(rollback.stderr, /backup preserved/);
    assert.deepEqual(await readdir(install), ["plaky115.exe"]);
    assert.equal(await readFile(target, "utf8"), "old");
    const corrupt = run({}, String.raw`
      function Get-FileHash([string] $Algorithm, [string] $LiteralPath) {
        if ([IO.Path]::GetFileName($LiteralPath) -like ".plaky115.backup.*") { [IO.File]::WriteAllText($LiteralPath, "damaged") }
        Microsoft.PowerShell.Utility\Get-FileHash -Algorithm $Algorithm -LiteralPath $LiteralPath
      }`);
    assert.notEqual(corrupt.status, 0);
    assert.match(corrupt.stderr, /could not create a verified backup/);
    assert.doesNotMatch(corrupt.stderr, /backup preserved/);
    assert.deepEqual(await readdir(install), ["plaky115.exe"]);
    assert.equal(await readFile(target, "utf8"), "old");
    const interrupted = run({ ...fail, PLAKY115_INSTALL_TEST_FAIL_RESTORE: "1" });
    assert.notEqual(interrupted.status, 0);
    assert.match(interrupted.stderr, /recovery backup preserved/);
    const backups = (await readdir(install)).filter(name => name.startsWith(".plaky115.backup."));
    assert.equal(backups.length, 1);
    assert.equal(interrupted.stderr.trim(), `replacement failed; recovery backup preserved at ${join(install, backups[0])}`);
    assert.equal(await readFile(join(install, backups[0]), "utf8"), "old");
    assert.equal(await readFile(target, "utf8"), "old");
    const success = run();
    assert.equal(success.status, 0, success.stderr);
    assert.equal(await readFile(target, "utf8"), "new");
    assert.deepEqual((await readdir(install)).sort(), [backups[0], "plaky115.exe"].sort());
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("PowerShell installer refuses an entry name that contains NUL and installs beside one that only spells a backslash and a zero", async t => {
  const probe = spawnSync("pwsh", ["-NoProfile", "-Command", "exit 0"]);
  if (probe.error?.code === "ENOENT") return t.skip("pwsh unavailable");
  assert.equal(probe.status, 0);
  const dir = await mkdtemp(join(tmpdir(), "plaky115-ps-names-test-"));
  try {
    const version = "v0.2.1";
    const name = "plaky115_Windows_x86_64.zip";
    const attempt = async (label, extraName) => {
      const release = join(dir, label, version);
      const install = join(dir, label, "install");
      await mkdir(release, { recursive: true });
      await mkdir(install);
      const archive = storedZip([["plaky115.exe", "new"], [extraName, "extra"]]);
      await writeFile(join(release, name), archive);
      await writeFile(join(release, "checksums.txt"), createHash("sha256").update(archive).digest("hex") + "  " + name + "\n");
      const result = spawnSync("pwsh", ["-NoProfile", "-Command",
        "try { & $env:INSTALLER_SCRIPT } catch { [Console]::Error.WriteLine($_.Exception.Message); exit 1 }"], {
        encoding: "utf8",
        env: { ...process.env, INSTALLER_SCRIPT: join(root, "cli/scripts/install.ps1"), PROCESSOR_ARCHITECTURE: "AMD64", PLAKY115_INSTALL_TESTING: "1",
          PLAKY115_VERSION: version, PLAKY115_INSTALL_DIR: install, PLAKY115_INSTALL_TEST_BASE_URL: pathToFileURL(join(dir, label)).href },
      });
      return { status: result.status, stderr: result.stderr.trim(), installed: await readdir(install), target: join(install, "plaky115.exe") };
    };

    // The name is refused as a name, before any entry is extracted or anything is written to the install directory.
    const refused = await attempt("nul", "unsafe\0name.txt");
    assert.deepEqual([refused.status, refused.stderr, refused.installed], [1, "archive contains an unsafe path", []]);

    // A backslash followed by a zero is two ordinary characters, not a NUL.
    const accepted = await attempt("backslash-zero", "notes\\0.9.txt");
    assert.deepEqual([accepted.status, accepted.stderr, accepted.installed], [0, "", ["plaky115.exe"]]);
    assert.equal(await readFile(accepted.target, "utf8"), "new");
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("both installers fail closed on checksum, archive path, and test-URL boundaries", async () => {
  const shell = await readFile(installer, "utf8");
  const powershell = await readFile(join(root, "cli/scripts/install.ps1"), "utf8");
  const ci = await readFile(join(root, ".github/workflows/ci.yml"), "utf8");
  assert.match(shell, /sha256sum|shasum/);
  assert.match(shell, /archive contains an unsafe path/);
  assert.match(shell, /MAX_REDIRECTS=5/);
  assert.match(shell, /CONNECT_TIMEOUT=10/);
  assert.match(shell, /TOTAL_TIMEOUT=120/);
  assert.match(shell, /ARCHIVE_MAX_BYTES/);
  assert.match(shell, /PLAKY115_INSTALL_TESTING/);
  assert.match(powershell, /Get-FileHash -Algorithm SHA256/);
  assert.match(powershell, /archive contains an unsafe path/);
  assert.match(powershell, /SocketsHttpHandler/);
  assert.match(powershell, /AllowAutoRedirect = \$false/);
  assert.match(powershell, /MaxRedirects = 5/);
  assert.match(powershell, /Copy-BoundedUrl/);
  assert.match(powershell, /PLAKY115_INSTALL_TESTING/);
  assert.match(powershell, /PLAKY115_INSTALL_TEST_FAIL_REPLACE/);
  assert.match(powershell, /PLAKY115_INSTALL_TEST_FAIL_RESTORE/);
  assert.match(powershell, /^#Requires -Version 7\.2$/m);
  assert.ok(powershell.includes("$PSVersionTable.PSVersion -lt [version]'7.2'"));
  assert.doesNotMatch(powershell, /::Replace\s*\(/i);
  // A single-quoted '\0' is a backslash and a zero in PowerShell, not NUL.
  assert.ok(powershell.includes("$entry.FullName.Contains([char]0)"), "archive entry names must be tested for a NUL character");
  assert.ok(!powershell.includes("'\\0'"), "'\\0' is not a NUL character in PowerShell");
  // Variable names are case-insensitive, so $matches is the automatic $Matches
  // that every -match overwrites. It is only ever read, as a capture group.
  assert.deepEqual(powershell.match(/\$matches\b(?!\[\d+\])/gi), null, "the automatic $Matches variable must not be assigned or used as a local");
  assert.equal(powershell.match(/\$Matches\[\d+\]/gi).length, 3);
  assert.ok(powershell.includes("$expectedHashes = @(Get-Content -LiteralPath $checksumsPath | ForEach-Object {"));
  assert.ok(powershell.includes('if ($expectedHashes.Count -ne 1) { throw "checksums.txt must contain exactly one entry for $archiveName" }'));
  assert.ok(powershell.includes('if ($actual -ine $expectedHashes[0]) { throw "checksum mismatch" }'));
  const gate = powershell.indexOf("$PSVersionTable.PSVersion -lt [version]'7.2'");
  for (const later of ["New-Item -ItemType Directory", 'Copy-BoundedUrl "$releaseBase/$archiveName"', "$expectedHashes = @(", "$entry.FullName.Contains([char]0)", "[System.IO.File]::Move($staged, $target, $true)"]) {
    assert.ok(gate !== -1 && powershell.indexOf(later) > gate, `the PowerShell version gate must precede: ${later}`);
  }
  const replacement = [
    '$originalHash = (Get-FileHash -Algorithm SHA256 -LiteralPath $target).Hash',
    '[System.IO.File]::Copy($target, $backup)',
    'if ((Get-FileHash -Algorithm SHA256 -LiteralPath $backup).Hash -ne $originalHash) { throw',
    '[System.IO.File]::Move($staged, $target, $true)',
    'if ([System.IO.File]::Exists($backup) -and (Get-FileHash -Algorithm SHA256 -LiteralPath $backup).Hash -eq $originalHash)',
    'throw "replacement failed; recovery backup preserved at $backup"',
    '[System.IO.File]::Delete($backup)',
  ];
  let previous = -1;
  for (const step of replacement) {
    const position = powershell.indexOf(step);
    assert.ok(position > previous, `Missing or out-of-order PowerShell replacement step: ${step}`);
    previous = position;
  }
  assert.doesNotMatch(powershell, /::(?:Delete|Move)\(\$target\b/i);
  assert.match(powershell, /SendAsync\(.*ResponseHeadersRead, \$deadline.Token\)/);
  assert.match(powershell, /ReadAsync\(\$buffer, 0, \$count, \$Token\)/);
  assert.doesNotMatch(powershell, /(?:Move|Remove)-Item -LiteralPath \$target/);
  assert.doesNotMatch(powershell, /Invoke-(?:WebRequest|RestMethod)/);
  for (const failure of ["checksum mismatch was not rejected", "archive traversal was not rejected", "replacement failure did not restore existing binary"]) {
    assert.match(ci, new RegExp(failure));
  }
  assert.doesNotMatch(`${shell}\n${powershell}`, /raw\.githubusercontent\.com.*\|\s*(bash|iex)/i);
});

test("Unix installer rejects non-SemVer tags before download", () => {
  for (const version of ["v1evil.2.3", "v01.2.3", "v1.0.0-01", "v1.0.0-alpha..1"]) {
    const result = spawnSync("bash", [installer], {
      encoding: "utf8",
      env: { ...process.env, PLAKY115_VERSION: version },
    });
    assert.notEqual(result.status, 0, version);
    assert.match(result.stderr, /exact v<semver> tag/i, version);
  }
});

test("shell and PowerShell installers keep the reviewed shared limits", async () => {
  const shell = await readFile(installer, "utf8");
  const powershell = await readFile(join(root, "cli/scripts/install.ps1"), "utf8");
  assert.deepEqual(installerLimits, {
    metadataBytes: 1 * 1024 * 1024,
    archiveBytes: 256 * 1024 * 1024,
    entryBytes: 256 * 1024 * 1024,
    entries: 32,
    connectTimeoutSeconds: 10,
    totalTimeoutSeconds: 120,
    maxRedirects: 5,
  });
  assert.match(shell, /METADATA_MAX_BYTES=\$\(\(1 \* 1024 \* 1024\)\)/);
  assert.match(shell, /ARCHIVE_MAX_BYTES=\$\(\(256 \* 1024 \* 1024\)\)/);
  assert.match(shell, /MAX_ENTRY_BYTES=\$\(\(256 \* 1024 \* 1024\)\)/);
  assert.match(powershell, /\$MetadataMaxBytes = 1MB/);
  assert.match(powershell, /\$ArchiveMaxBytes = 256MB/);
  assert.match(powershell, /\$MaxEntryBytes = 256MB/);
});

async function createFixture({ checksum, mode } = {}) {
  const rootDir = await mkdtemp(join(tmpdir(), "plaky115-installer-test-"));
  const release = join(rootDir, "releases", "v0.2.1");
  const payload = join(rootDir, "payload");
  const install = join(rootDir, "install with spaces");
  await Promise.all([mkdir(release, { recursive: true }), mkdir(payload), mkdir(install)]);
  await writeFile(join(install, "plaky115"), "old binary\n", { mode: 0o755 });
  const archive = join(release, archiveName());
  if (mode === "traversal") {
    execFileSync("python3", ["-c", [
      "import io, sys, tarfile",
      "with tarfile.open(sys.argv[1], 'w:gz') as archive:",
      "  info = tarfile.TarInfo('../escape')",
      "  info.size = 1",
      "  archive.addfile(info, io.BytesIO(b'x'))",
    ].join("\n"), archive]);
  } else if (mode === "missing") {
    await writeFile(join(payload, "README.md"), "missing\n");
    execFileSync("tar", ["-czf", archive, "README.md"], { cwd: payload });
  } else if (mode === "symlink") {
    await writeFile(join(payload, "plaky115"), "new binary\n");
    execFileSync("ln", ["-s", "plaky115", join(payload, "link")]);
    execFileSync("tar", ["-czf", archive, "plaky115", "link"], { cwd: payload });
  } else {
    await writeFile(join(payload, "plaky115"), "new binary\n");
    await chmod(join(payload, "plaky115"), 0o755);
    if (mode === "oversized-entry") await truncate(join(payload, "plaky115"), installerLimits.entryBytes + 1);
    execFileSync("tar", ["-czf", archive, "plaky115"], { cwd: payload });
  }
  const actual = execFileSync("shasum", ["-a", "256", archive], { encoding: "utf8" }).split(/\s+/)[0];
  const line = `${checksum ?? actual}  ${archiveName()}\n`;
  await writeFile(join(release, "checksums.txt"), mode === "duplicate" ? line + line : line);
  return { root: rootDir, releaseRoot: join(rootDir, "releases"), install };
}

// A zip of stored entries, written byte by byte: zip tools truncate or refuse a name that contains NUL.
function storedZip(entries) {
  const locals = [];
  const records = [];
  let offset = 0;
  for (const [name, text] of entries) {
    const file = Buffer.from(name, "latin1");
    const data = Buffer.from(text);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); // local file header
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(33, 12); // modification date
    local.writeUInt32LE(crc32(data), 14);
    local.writeUInt32LE(data.length, 18); // compressed size: stored
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(file.length, 26);
    const record = Buffer.alloc(46);
    record.writeUInt32LE(0x02014b50, 0); // central directory header
    record.writeUInt16LE(20, 4);
    local.copy(record, 6, 4, 30);
    record.writeUInt32LE(offset, 42);
    locals.push(local, file, data);
    records.push(record, file);
    offset += local.length + file.length + data.length;
  }
  const directory = Buffer.concat(records);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); // end of central directory
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

function runInstaller(fixture, extraEnv = {}) {
  return spawnSync("/bin/bash", [installer], { encoding: "utf8", env: {
    ...process.env, PLAKY115_VERSION: "v0.2.1", PLAKY115_INSTALL_DIR: fixture.install,
    PLAKY115_INSTALL_TESTING: "1", PLAKY115_INSTALL_TEST_BASE_URL: `file://${fixture.releaseRoot}`, ...extraEnv,
  } });
}

function archiveName() {
  const os = process.platform === "darwin" ? "Darwin" : "Linux";
  const arch = process.arch === "arm64" ? "arm64" : "x86_64";
  return `plaky115_${os}_${arch}.tar.gz`;
}
