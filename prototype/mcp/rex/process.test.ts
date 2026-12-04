import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { test } from "node:test";
import { createRexRun } from "./process.ts";

test("the Rex runner pins its endpoint, returns the requested tail and rejects oversized metadata", async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "rex-mcp-test-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const executable = join(directory, "rex-fixture");
  await writeFile(executable, `#!${process.execPath}
const args = process.argv.slice(2);
if (args[5] === "overflow") {
  process.stdout.write("x".repeat(200000));
} else {
  process.stderr.write("synthetic stderr must not appear");
  process.stdout.write(JSON.stringify({ args, environment: Object.keys(process.env).filter((key) => key !== "__CF_USER_TEXT_ENCODING").sort() }));
}
`, { mode: 0o700 });
  const run = createRexRun({ executable, socketPath: "/tmp/synthetic Rex/server.sock", home: "/tmp/home" });
  const result = JSON.parse(await run(["ls", "--json"]));
  assert.deepEqual(result, {
    args: ["--autostart=false", "--server", "unix:///tmp/synthetic%20Rex/server.sock", "--timeout", "5s", "ls", "--json"],
    environment: ["HOME"],
  });
  assert.equal(await run(["overflow"], { tailBytes: 7 }), "xxxxxxx");
  await assert.rejects(run(["overflow"]), /metadata exceeded/);
});
