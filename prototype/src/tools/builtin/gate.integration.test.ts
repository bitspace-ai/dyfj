import { MapEnv } from "../../../testing/fakes/map-env.ts";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, mkdir, symlink, stat, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { createCommandRegistry } from "../registry.ts";
import { invokeCommandWithEvent } from "../invoke.ts";
import type { CommandCall } from "../definition.ts";

// Every call writes its `policy_decision` record before its `tool_call` event;
// these cases read the tool_call event, the pair's second row.
function toolCall<T extends { event_type: string }>(events: T[]): T {
  const found = events.find((event) => event.event_type === "tool_call");
  assert.ok(found !== undefined, "the call wrote a tool_call event");
  return found;
}


const call = (id: string, args: Record<string, unknown>): CommandCall => ({
  commandId: id, callId: "c", caller: { principalId: "m", principalType: "agent" }, arguments: args,
});
async function fixture(script: string, timeoutSeconds = 10) {
  const { GateRuns } = await import("./gate-runs.ts");
  const { defineGateTools } = await import("./gate.ts");
  const base = await mkdtemp(join(tmpdir(), "gate-run-"));
  const root = join(base, "workspace");
  const home = join(base, "home");
  await mkdir(root); await mkdir(home);
  const logRoot = join(home, ".dyfj", "log");
  const runs = new GateRuns(new MapEnv({ HOME: home, DYFJ_ROOT: join(base, "config-root") }));
  const config = { commands: { full: [process.execPath, "-e", script] }, timeoutSeconds };
  const tools = defineGateTools({ config, runs, sessionId: "one", workspaceRoot: root });
  const registry = createCommandRegistry(); tools.forEach(t => registry.register(t));
  const execute = async (id: string, args: Record<string, unknown>) => tools.find(tool => tool.id === id)!.executor(call(id, args), { authzBasis: "test" });
  return { root, logRoot, runs, registry, execute,
    close: async () => { await runs.close(); await rm(base, { recursive: true, force: true }); },
  };
}

it("gate runs: one active run, session isolation, and unknown after restart", async () => {
  const h = await fixture("setInterval(() => {}, 1000)");
  try {
    const started = await h.execute("gate/start", { mode: "full" });
    await assert.rejects(h.execute("gate/start", { mode: "full" }), new RegExp(started.run));
    assert.equal(h.runs.get("other", started.run).state, "unknown");
    assert.equal((await h.runs.wait("other", started.run, 0)).state, "unknown");
    assert.equal(h.runs.cancel("other", started.run).state, "unknown");
    assert.equal(h.runs.get("one", started.run).state, "running");
    const { GateRuns } = await import("./gate-runs.ts");
    assert.equal(new GateRuns().get("one", started.run).state, "unknown");
  } finally { await h.close(); }
});

for (const [code, state] of [[0, "passed"], [7, "failed"]] as const) {
  it(`gate wait: ${state} records exit ${code}, final status and full log`, async () => {
    const line = 'gate-status {"result":"' + (code === 0 ? "pass" : "fail") + '"}';
    const h = await fixture(`console.log('x'.repeat(40000)); console.log(${JSON.stringify(line)}); process.exitCode=${code}`);
    try {
      const started = await h.execute("gate/start", { mode: "full" });
      const done = await h.execute("gate/wait", { run: started.run, wait_seconds: 30 });
      assert.equal(done.state, state); assert.equal(done.exitCode, code);
      assert.equal(done.statusLine, line); assert.ok(Buffer.byteLength(done.tail) <= 16384);
      assert.equal(done.logPath, join(h.logRoot, "gate", "one", `${started.run}.log`));
      assert.ok((await readFile(done.logPath!, "utf8")).length > 40000);
    } finally { await h.close(); }
  });
}

const stubborn = `const {spawn}=require('node:child_process');
process.on('SIGTERM',()=>{});
const child=spawn(process.execPath,['-e',"process.on('SIGTERM',()=>{});setInterval(()=>{},1000)"],{stdio:'inherit'});
console.log('child:'+child.pid); setInterval(()=>{},1000);`;
for (const cancel of [false, true]) {
  it(`gate ${cancel ? "cancel" : "timeout"}: kills a SIGTERM-ignoring process group`, async () => {
    const h = await fixture(stubborn, cancel ? 10 : 1);
    let child: number | undefined;
    try {
      const started = await h.execute("gate/start", { mode: "full" });
      for (let i = 0; i < 100; i++) {
        const match = h.runs.get("one", started.run).tail.match(/child:(\d+)/);
        if (match) { child = Number(match[1]); break; }
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      assert.ok(child, "stand-in child started");
      if (cancel) await h.execute("gate/cancel", { run: started.run });
      const done = await h.execute("gate/wait", { run: started.run, wait_seconds: 30 });
      assert.equal(done.state, cancel ? "cancelled" : "timed-out");
      for (let i = 0; i < 100; i++) {
        try { process.kill(child, 0); } catch { child = undefined; break; }
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      assert.equal(child, undefined, "descendant stopped without ps");
    } finally { await h.close(); }
  });
}

it("gate start: records exactly one tool_call with mode and paths", async () => {
  const h = await fixture("console.log('ok')");
  try {
    const events: Array<{ event_type: string }> = [];
    await invokeCommandWithEvent(h.registry, call("gate/start", { mode: "full", reason: "test" }), {
      sessionId: "one", traceId: "trace", writeEvent: event => { events.push(event); },
    }, async () => ({ decision: "approve" }), { permissionLevel: "operator", loopback: true });
    // The pair every call writes: the decision record, then the tool_call.
    assert.equal(events.length, 2);
    assert.deepStrictEqual(
      events.map((event) => event.event_type),
      ["policy_decision", "tool_call"],
    );
    assert.match(JSON.stringify(toolCall(events)), /gate\/start/);
    assert.match(JSON.stringify(toolCall(events)), /full/);
    assert.match(JSON.stringify(toolCall(events)), /paths/);
  } finally { await h.close(); }
});

for (const workspaceLink of ["logs", "logs/gate"]) {
  it(`gate logs: runtime log directory is independent of workspace ${workspaceLink} symlink`, async t => {
    const h = await fixture("console.log('runtime-owned log')");
    try {
      const target = join(h.root, "elsewhere");
      await mkdir(target);
      if (workspaceLink === "logs/gate") await mkdir(join(h.root, "logs"));
      await symlink(target, join(h.root, workspaceLink));
      const started = await h.execute("gate/start", { mode: "full" });
      const done = await h.execute("gate/wait", { run: started.run, wait_seconds: 10 });
      assert.equal(done.state, "passed");
      assert.equal(done.logPath, join(h.logRoot, "gate", "one", `${started.run}.log`));
      assert.equal(done.logPath!.startsWith(h.root + "/"), false);
      assert.deepEqual(await readdir(target), []);
      for (const dir of [h.logRoot, join(h.logRoot, "gate"), join(h.logRoot, "gate", "one")]) {
        assert.equal((await stat(dir)).mode & 0o777, 0o700);
      }
      assert.equal((await stat(done.logPath!)).mode & 0o777, 0o600);
      t.diagnostic(`gate log path: ${done.logPath}`);
    } finally { await h.close(); }
  });
}
