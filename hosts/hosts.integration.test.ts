// Parley inside other agents, through the boundary those agents use: an MCP
// client (standing in for Claude Code or Codex) starts `parley mcp <host>`,
// lists and calls the parley tool, and receives messages the way the host
// would (Claude's inbox socket, a `codex queue` command, or hook output).
import test from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { chmodSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { createInterface } from "node:readline";
import { startHostedSession } from "./hosted-session.ts";

const repo = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
// The source by default; PARLEY_TEST_HOST_BIN=plugins/parley/parley.mjs checks the built plugin.
const bin = process.env.PARLEY_TEST_HOST_BIN ? path.resolve(repo, process.env.PARLEY_TEST_HOST_BIN) : path.join(repo, "bin", "parley.mjs");

function cleanEnv(extra: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (key.startsWith("PI_PARLEY_") || key.startsWith("PI_SUBAGENT_") || key.startsWith("FLIGHTDECK_") || key.startsWith("CLAUDE") || key.startsWith("CODEX") || key === "PI_CODING_AGENT_DIR") continue;
    env[key] = value;
  }
  return { ...env, PI_PARLEY_LINK_BY_DEFAULT: "0", ...extra };
}

/** A minimal MCP client over the server's stdio. */
function mcpClient(child: ChildProcess) {
  let next = 1;
  const waiting = new Map<number, (message: any) => void>();
  createInterface({ input: child.stdout! }).on("line", (line) => {
    const message = JSON.parse(line);
    if (message.id !== undefined) { waiting.get(message.id)?.(message); waiting.delete(message.id); }
  });
  const request = (method: string, params: Record<string, unknown> = {}) => new Promise<any>((resolve) => {
    const id = next++;
    waiting.set(id, resolve);
    child.stdin!.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
  });
  return {
    request,
    async start() {
      const init = await request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "stand-in", version: "1" } });
      child.stdin!.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
      return init;
    },
    call: async (args: Record<string, unknown>) => {
      const result = await request("tools/call", { name: "parley", arguments: args });
      return { text: result.result.content.map((part: { text: string }) => part.text).join("\n"), isError: result.result.isError };
    },
  };
}

async function eventually(check: () => boolean | Promise<boolean>, what: string, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) { if (await check()) return; await new Promise((r) => setTimeout(r, 100)); }
  assert.fail(what);
}

/** A colleague in an ordinary Parley session on the same broker. */
async function colleague(agentDir: string, root: string) {
  // This process's Parley lives in the test's agent directory for the whole test.
  process.env.PI_CODING_AGENT_DIR = agentDir;
  process.env.PI_PARLEY_LINK_BY_DEFAULT = "0";
  const received: string[] = [];
  const session = await startHostedSession({
    sessionId: "colleague-session", cwd: root, defaultName: () => "colleague",
    stateFile: () => path.join(root, "colleague.jsonl"), deliver: (delivery) => received.push(delivery.text),
  });
  return { session, received };
}

test("in Claude Code, the parley tool works through MCP, and a message wakes the session through its inbox", { timeout: 60_000, skip: process.platform === "win32" }, async () => {
  const root = mkdtempSync("/tmp/pl-hosts-");
  const agentDir = path.join(root, "agent");
  mkdirSync(agentDir, { recursive: true });
  // Claude's cross-session inbox, standing in: records what's written to it.
  const inboxFrames: any[] = [];
  const inboxPath = path.join(root, "inbox.sock");
  const inbox = net.createServer((socket) => {
    let buffer = "";
    socket.on("data", (chunk) => { buffer += chunk; });
    socket.on("end", () => { for (const line of buffer.split("\n").filter(Boolean)) inboxFrames.push(JSON.parse(line)); });
  }).listen(inboxPath);
  const server = spawn(process.execPath, [bin, "mcp", "claude"], {
    cwd: root, stdio: ["pipe", "pipe", "pipe"],
    env: cleanEnv({ PI_CODING_AGENT_DIR: agentDir, CLAUDE_CODE_SESSION_ID: "claude-session-1", CLAUDE_PROJECT_DIR: root,
      CLAUDE_CODE_MESSAGING_SOCKET: inboxPath, CLAUDE_CODE_MESSAGING_TOKEN: "token-123" }),
  });
  let stderr = ""; server.stderr!.on("data", (d) => { stderr += d; });
  const client = mcpClient(server);
  let other: Awaited<ReturnType<typeof colleague>> | undefined;
  try {
    const init = await client.start();
    assert.equal(init.result.serverInfo.name, "parley");
    const listed = await client.request("tools/list");
    assert.deepEqual(listed.result.tools.map((tool: { name: string }) => tool.name), ["parley"], stderr);
    assert.ok(listed.result.tools[0].inputSchema.properties.action, "the tool's schema is Parley's own");

    other = await colleague(agentDir, root);
    let roster = "";
    await eventually(async () => /• colleague/.test(roster = (await client.call({ action: "list" })).text), "the colleague appears");
    assert.match(roster, new RegExp(`• ${path.basename(root)}:claude .*\\[self`), "named after its project, as a Claude session");

    // A colleague asks; the idle Claude session is woken through its inbox.
    await other.session.call({ action: "ask", to: `${path.basename(root)}:claude`, message: "Which build is green?", blocking: false });
    await eventually(() => inboxFrames.some((frame) => frame.type === "user"), "the ask reaches Claude's inbox");
    assert.deepEqual(inboxFrames[0], { type: "auth", token: "token-123" });
    const delivered = inboxFrames.find((frame) => frame.type === "user");
    assert.match(delivered.message.content, /From colleague[\s\S]*Which build is green\?/);
    assert.equal(delivered.priority, "next");

    // Claude answers with the tool, and the answer reaches the colleague threaded.
    const reply = await client.call({ action: "reply", message: "main is green" });
    assert.equal(reply.isError, false, reply.text);
    await eventually(() => other!.received.some((text) => /main is green/.test(text) && /Reply to your message/.test(text)), "the answer arrives as a reply");
  } finally {
    await other?.session.stop();
    delete process.env.PI_CODING_AGENT_DIR;
    server.kill("SIGTERM");
    inbox.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("in Codex, the server learns its thread from the first hook, wakes it with codex queue, and hooks hand over what couldn't wake it", { timeout: 60_000, skip: process.platform === "win32" }, async () => {
  const root = mkdtempSync("/tmp/pl-hosts-");
  const agentDir = path.join(root, "agent");
  mkdirSync(agentDir, { recursive: true });
  // `codex`, standing in: records queued messages; can be told to refuse.
  const queued = path.join(root, "queued.jsonl");
  const fakeCodex = path.join(root, "codex");
  writeFileSync(fakeCodex, `#!/bin/sh\nif [ "$1" = queue ] && [ "$2" = --help ]; then exit 0; fi\nif [ -f ${root}/refuse ]; then exit 1; fi\nprintf '%s\\n' "$*" >> ${queued}\n`);
  chmodSync(fakeCodex, 0o755);
  const env = cleanEnv({ PI_CODING_AGENT_DIR: agentDir, PI_PARLEY_CODEX_BIN: fakeCodex });
  const server = spawn(process.execPath, [bin, "mcp", "codex"], { cwd: root, stdio: ["pipe", "pipe", "pipe"], env });
  let stderr = ""; server.stderr!.on("data", (d) => { stderr += d; });
  const client = mcpClient(server);
  // Hooks run as the host's children, like the server: here, this test process's.
  const hook = (event: string, payload: Record<string, unknown>) => new Promise<string>((resolve) => {
    const child = spawn(process.execPath, [bin, "hook", event], { stdio: ["pipe", "pipe", "inherit"], env });
    let out = ""; child.stdout!.on("data", (d) => { out += d; });
    child.on("close", () => resolve(out.trim()));
    // Codex hooks say which folder the session works in.
    child.stdin!.end(JSON.stringify({ hook_event_name: event, session_id: "thread-42", cwd: root, ...payload }));
  });
  let other: Awaited<ReturnType<typeof colleague>> | undefined;
  try {
    // Codex runs SessionStart while its MCP servers start; it may come first.
    await hook("SessionStart", { source: "startup" });
    await client.start();
    const listed = await client.request("tools/list");
    assert.equal(listed.result.tools[0]?.name, "parley", stderr);

    other = await colleague(agentDir, root);
    await eventually(async () => new RegExp(`• ${path.basename(root)}:codex `).test((await other!.session.call({ action: "list" })).text), "the Codex session joins");
    await other.session.call({ action: "send", to: `${path.basename(root)}:codex`, message: "deploy finished" });
    await eventually(() => { try { return /queue --thread thread-42 --message [\s\S]*deploy finished/.test(readFileSync(queued, "utf8")); } catch { return false; } },
      "the message is queued into the thread the hook named");

    // When Codex can't queue, the next turn boundary hands the message over.
    writeFileSync(path.join(root, "refuse"), "");
    await other.session.call({ action: "send", to: `${path.basename(root)}:codex`, message: "tests failing on main" });
    let handed = "";
    await eventually(async () => (handed = await hook("Stop", {})) !== "", "the next turn boundary hands the message over");
    const stop = JSON.parse(handed);
    assert.equal(stop.decision, "block");
    assert.match(stop.reason, /tests failing on main/);
    assert.equal(await hook("Stop", {}), "", "handed over once");
  } finally {
    await other?.session.stop();
    delete process.env.PI_CODING_AGENT_DIR;
    server.kill("SIGTERM");
    rmSync(root, { recursive: true, force: true });
  }
});

test("with inboundTrigger \"never\", a message waits for the person's next prompt, and an answer still wakes the session", { timeout: 60_000, skip: process.platform === "win32" }, async () => {
  const root = mkdtempSync("/tmp/pl-hosts-");
  const agentDir = path.join(root, "agent");
  mkdirSync(path.join(agentDir, "parley"), { recursive: true });
  writeFileSync(path.join(agentDir, "parley", "config.json"), JSON.stringify({ inboundTrigger: "never" }));
  const queued = path.join(root, "queued.jsonl");
  const fakeCodex = path.join(root, "codex");
  writeFileSync(fakeCodex, `#!/bin/sh\nif [ "$2" = --help ]; then exit 0; fi\nprintf '%s\\n' "$*" >> ${queued}\n`);
  chmodSync(fakeCodex, 0o755);
  const env = cleanEnv({ PI_CODING_AGENT_DIR: agentDir, PI_PARLEY_CODEX_BIN: fakeCodex });
  const server = spawn(process.execPath, [bin, "mcp", "codex"], { cwd: root, stdio: ["pipe", "pipe", "inherit"], env });
  const client = mcpClient(server);
  const hook = (event: string) => new Promise<string>((resolve) => {
    const child = spawn(process.execPath, [bin, "hook", event], { stdio: ["pipe", "pipe", "inherit"], env });
    let out = ""; child.stdout!.on("data", (d) => { out += d; });
    child.on("close", () => resolve(out.trim()));
    child.stdin!.end(JSON.stringify({ hook_event_name: event, session_id: "thread-9", cwd: root }));
  });
  const wakes = () => { try { return readFileSync(queued, "utf8"); } catch { return ""; } };
  let other: Awaited<ReturnType<typeof colleague>> | undefined;
  try {
    await client.start();
    await hook("SessionStart");
    other = await colleague(agentDir, root);
    const name = `${path.basename(root)}:codex`;
    await eventually(async () => new RegExp(`• ${name} `).test((await other!.session.call({ action: "list" })).text), "the session joins");
    await other.session.call({ action: "send", to: name, message: "no hurry" });
    await new Promise((r) => setTimeout(r, 1_500));
    assert.equal(wakes(), "", "it isn't woken");
    assert.equal(await hook("Stop"), "", "a finished turn isn't extended for it");
    assert.match(await hook("UserPromptSubmit"), /no hurry/, "the person's next prompt brings it along");
    await hook("Stop");

    const list = (await other.session.call({ action: "status" })).text;
    const self = /Session: (\S+)/.exec(list)![1]!;
    await client.request("tools/call", { name: "parley", arguments: { action: "ask", to: self, message: "which branch?", blocking: false }, _meta: { threadId: "thread-9" } });
    await eventually(async () => /which branch/.test((await other!.session.call({ action: "pending" })).text), "the question arrives");
    await other.session.call({ action: "reply", message: "main" });
    await eventually(() => /Reply to[\s\S]*main/.test(wakes()), "the answer it asked for wakes it");
  } finally {
    await other?.session.stop();
    delete process.env.PI_CODING_AGENT_DIR;
    server.stdin!.end(); server.kill("SIGTERM");
    rmSync(root, { recursive: true, force: true });
  }
});

test("a session's hooks reach its server when a version manager's shim starts every node", { timeout: 60_000, skip: process.platform === "win32" }, async () => {
  const root = mkdtempSync("/tmp/pl-hosts-");
  const agentDir = path.join(root, "agent");
  mkdirSync(agentDir, { recursive: true });
  // Like Volta's: a `node` that stays running as the real one's parent.
  const shim = path.join(root, "node");
  writeFileSync(shim, `#!/bin/sh\n"${process.execPath}" "$@"\nexit $?\n`);
  chmodSync(shim, 0o755);
  const env = cleanEnv({ PI_CODING_AGENT_DIR: agentDir, PI_PARLEY_CODEX_BIN: "/nonexistent/codex" });
  const server = spawn(shim, [bin, "mcp", "codex"], { cwd: root, stdio: ["pipe", "pipe", "pipe"], env });
  const client = mcpClient(server);
  // Codex runs a hook's command line in a shell.
  const hook = (event: string) => new Promise<string>((resolve) => {
    const child = spawn("/bin/sh", ["-c", `"${shim}" "${bin}" hook ${event}`], { cwd: root, stdio: ["pipe", "pipe", "inherit"], env });
    let out = ""; child.stdout!.on("data", (d) => { out += d; });
    child.on("close", () => resolve(out.trim()));
    child.stdin!.end(JSON.stringify({ hook_event_name: event, session_id: "thread-5", cwd: root }));
  });
  let other: Awaited<ReturnType<typeof colleague>> | undefined;
  try {
    await client.start();
    await hook("SessionStart");
    other = await colleague(agentDir, root);
    const name = `${path.basename(root)}:codex`;
    await eventually(async () => new RegExp(`• ${name} `).test((await other!.session.call({ action: "list" })).text), "the session joins from its first hook");
    await other.session.call({ action: "send", to: name, message: "tests failing on main" });
    let handed = "";
    await eventually(async () => (handed = await hook("Stop")) !== "", "a message that couldn't wake it is handed over when its turn ends");
    assert.match(JSON.parse(handed).reason, /tests failing on main/);
  } finally {
    await other?.session.stop();
    delete process.env.PI_CODING_AGENT_DIR;
    server.stdin!.end();
    server.kill("SIGTERM");
    rmSync(root, { recursive: true, force: true });
  }
});

test("two Codex sessions under one shared app server each get their own hooks and wakes", { timeout: 60_000, skip: process.platform === "win32" }, async () => {
  const root = mkdtempSync("/tmp/pl-hosts-");
  const agentDir = path.join(root, "agent");
  const queued = path.join(root, "queued.jsonl");
  const fakeCodex = path.join(root, "codex");
  mkdirSync(agentDir, { recursive: true });
  // One line per queued message: "<thread> <message on one line>".
  writeFileSync(fakeCodex, `#!/bin/sh\nif [ "$1" = queue ] && [ "$2" = --help ]; then exit 0; fi\nprintf '%s %s\\n' "$3" "$(printf '%s' "$5" | tr '\\n' ' ')" >> ${queued}\n`);
  chmodSync(fakeCodex, 0o755);
  const env = cleanEnv({ PI_CODING_AGENT_DIR: agentDir, PI_PARLEY_CODEX_BIN: fakeCodex });
  // Like Codex's daemon: one parent (this process) for both sessions' servers and hooks.
  const projects = ["alpha", "beta"].map((name) => { const dir = path.join(root, name); mkdirSync(dir); return dir; });
  const servers = projects.map((cwd) => spawn(process.execPath, [bin, "mcp", "codex"], { cwd, stdio: ["pipe", "pipe", "pipe"], env }));
  const clients = servers.map(mcpClient);
  const hook = (event: string, cwd: string, threadId: string) => new Promise<string>((resolve) => {
    const child = spawn(process.execPath, [bin, "hook", event], { cwd, stdio: ["pipe", "pipe", "inherit"], env });
    let out = ""; child.stdout!.on("data", (d) => { out += d; });
    child.on("close", () => resolve(out.trim()));
    child.stdin!.end(JSON.stringify({ hook_event_name: event, session_id: threadId, cwd }));
  });
  let other: Awaited<ReturnType<typeof colleague>> | undefined;
  try {
    await Promise.all(clients.map((client) => client.start()));
    await new Promise((r) => setTimeout(r, 500));
    await hook("SessionStart", projects[1]!, "thread-beta");
    await hook("SessionStart", projects[0]!, "thread-alpha");
    await Promise.all(clients.map((client) => client.request("tools/list")));
    other = await colleague(agentDir, root);
    await eventually(async () => /alpha:codex[\s\S]*beta:codex|beta:codex[\s\S]*alpha:codex/.test((await other!.session.call({ action: "list" })).text), "both sessions appear");
    await other.session.call({ action: "send", to: "alpha:codex", message: "for alpha" });
    await other.session.call({ action: "send", to: "beta:codex", message: "for beta" });
    await eventually(() => { try { const text = readFileSync(queued, "utf8"); return /^thread-alpha .*for alpha/m.test(text) && /^thread-beta .*for beta/m.test(text) && !/^thread-alpha .*for beta/m.test(text); } catch { return false; } },
      "each message is queued into its own session's thread");
  } finally {
    await other?.session.stop();
    delete process.env.PI_CODING_AGENT_DIR;
    for (const server of servers) server.kill("SIGTERM");
    rmSync(root, { recursive: true, force: true });
  }
});

/** An app server: the parent of every thread's Parley server and hooks, in one folder. Its
 * `codex queue` writes "<thread> <message>" lines, or fails while `refuse` exists. */
async function appServer() {
  const root = mkdtempSync("/tmp/pl-hosts-");
  const agentDir = path.join(root, "agent");
  const queued = path.join(root, "queued.jsonl");
  const fakeCodex = path.join(root, "codex");
  mkdirSync(agentDir, { recursive: true });
  writeFileSync(fakeCodex, `#!/bin/sh\nif [ "$1" = queue ] && [ "$2" = --help ]; then exit 0; fi\nif [ -f ${root}/refuse ]; then exit 1; fi\nprintf '%s %s\\n' "$3" "$(printf '%s' "$5" | tr '\\n' ' ')" >> ${queued}\n`);
  chmodSync(fakeCodex, 0o755);
  const script = path.join(root, "app-server.mjs");
  writeFileSync(script, `
    import { spawn } from "node:child_process";
    import net from "node:net";
    const bin = process.argv[2];
    process.on("message", ({ id, serve, event, payload }) => {
      const child = spawn(process.execPath, serve ? [bin, "mcp", "codex"] : [bin, "hook", event], { stdio: ["pipe", "pipe", "inherit"] });
      if (serve) { net.connect(serve, function () { child.stdout.pipe(this); this.pipe(child.stdin); process.send({ id }); }); return; }
      let out = ""; child.stdout.on("data", (d) => { out += d; });
      child.on("close", () => process.send({ id, out: out.trim() }));
      child.stdin.end(JSON.stringify({ hook_event_name: event, cwd: process.cwd(), ...payload }));
    });
  `);
  const app = spawn(process.execPath, [script, bin, "app-server"], { cwd: root, stdio: ["ignore", "inherit", "inherit", "ipc"], env: cleanEnv({ PI_CODING_AGENT_DIR: agentDir, PI_PARLEY_CODEX_BIN: fakeCodex }) });
  let next = 0;
  const ask = (message: object) => new Promise<{ out?: string }>((resolve) => {
    const id = next++;
    const on = (reply: any) => { if (reply.id === id) { app.off("message", on); resolve(reply); } };
    app.on("message", on); app.send({ id, ...message });
  });
  const listeners: net.Server[] = [];
  return {
    root, agentDir, name: `${path.basename(root)}:codex`,
    refuse: () => writeFileSync(path.join(root, "refuse"), ""),
    queued: () => { try { return readFileSync(queued, "utf8"); } catch { return ""; } },
    /** Start a thread's Parley server, as the app does before its first prompt. */
    async open(thread: string) {
      const socketPath = path.join(root, `${listeners.length}.sock`);
      const connected = new Promise<net.Socket>((resolve) => { listeners.push(net.createServer(resolve).listen(socketPath)); });
      await new Promise((r) => setTimeout(r, 50));
      const [socket] = await Promise.all([connected, ask({ serve: socketPath })]);
      const client = mcpClient({ stdout: socket, stdin: socket } as unknown as ChildProcess);
      await client.start();
      await client.request("tools/list");
      return async (args: Record<string, unknown>) => (await client.request("tools/call", { name: "parley", arguments: args, _meta: { threadId: thread } })).result.content[0].text as string;
    },
    hook: async (event: string, thread: string, kept = true) =>
      (await ask({ event, payload: { session_id: thread, transcript_path: kept ? `/sessions/${thread}.jsonl` : null } })).out ?? "",
    async turn(thread: string, kept = true) { for (const event of ["SessionStart", "UserPromptSubmit", "Stop"]) await this.hook(event, thread, kept); },
    close() { app.kill("SIGTERM"); for (const listener of listeners) listener.close(); rmSync(root, { recursive: true, force: true }); },
  };
}

test("in an app server, the app's own passing threads don't take over a chat's wakes, turns or messages", { timeout: 60_000, skip: process.platform === "win32" }, async () => {
  const app = await appServer();
  let other: Awaited<ReturnType<typeof colleague>> | undefined;
  try {
    await app.open("chat");
    await app.turn("chat");
    other = await colleague(app.agentDir, app.root);
    const row = async () => (await other!.session.call({ action: "list" })).text.split("\n").find((line) => line.startsWith(`• ${app.name} `)) ?? "";
    await eventually(async () => (await row()) !== "", "the chat joins");

    for (const event of ["SessionStart", "UserPromptSubmit"]) await app.hook(event, "helper", false);
    await new Promise((r) => setTimeout(r, 500));
    assert.match(await row(), /\[[^\]]*idle/, "a helper's turn isn't the chat's");
    await other.session.call({ action: "send", to: app.name, message: "are you there" });
    await eventually(() => /are you there/.test(app.queued()), "the message is queued");
    assert.match(app.queued(), /^chat /);

    app.refuse();
    await other.session.call({ action: "send", to: app.name, message: "only for the chat" });
    await new Promise((r) => setTimeout(r, 1_000));
    assert.equal(await app.hook("Stop", "helper", false), "", "a helper isn't handed the chat's message");
    assert.match(await app.hook("Stop", "chat"), /only for the chat/);
  } finally {
    await other?.session.stop();
    delete process.env.PI_CODING_AGENT_DIR;
    app.close();
  }
});

test("two chats open in one folder of an app server are each woken as themselves, whichever is prompted first", { timeout: 60_000, skip: process.platform === "win32" }, async () => {
  const app = await appServer();
  let other: Awaited<ReturnType<typeof colleague>> | undefined;
  try {
    const first = await app.open("first"), second = await app.open("second");
    // The second is prompted first, and its helper runs before the first chat's first prompt.
    await app.turn("second"); await app.turn("helper", false); await app.turn("first");
    // Each then uses the tool, through its own server.
    await first({ action: "rename", name: "first-chat" });
    await second({ action: "rename", name: "second-chat" });
    await app.turn("first"); await app.turn("second");
    other = await colleague(app.agentDir, app.root);
    const names = async () => (await other!.session.call({ action: "list" })).text.split("\n").flatMap((line) => /^• (\S+) .*Codex/.exec(line)?.[1] ?? []).sort();
    await eventually(async () => (await names()).join() === "first-chat,second-chat", "both are there, once each");
    await other.session.call({ action: "send", to: "first-chat", message: "for-first" });
    await other.session.call({ action: "send", to: "second-chat", message: "for-second" });
    await eventually(() => app.queued().trim().split("\n").length >= 2, "both are queued");
    assert.match(app.queued(), /^first .*for-first/m);
    assert.match(app.queued(), /^second .*for-second/m);
  } finally {
    await other?.session.stop();
    delete process.env.PI_CODING_AGENT_DIR;
    app.close();
  }
});

test("a server no host session claims (a health check, an app server's spare) lists its tool but never appears as a session", { timeout: 60_000, skip: process.platform === "win32" }, async () => {
  const root = mkdtempSync("/tmp/pl-hosts-");
  const agentDir = path.join(root, "agent");
  mkdirSync(agentDir, { recursive: true });
  const env = cleanEnv({ PI_CODING_AGENT_DIR: agentDir });
  const servers = ["claude", "codex"].map((host) => spawn(process.execPath, [bin, "mcp", host], { cwd: root, stdio: ["pipe", "pipe", "pipe"], env }));
  let other: Awaited<ReturnType<typeof colleague>> | undefined;
  try {
    for (const client of servers.map(mcpClient)) {
      await client.start();
      const listed = await client.request("tools/list");
      assert.equal(listed.result.tools[0]?.name, "parley", "the host still sees the tool at once");
    }
    other = await colleague(agentDir, root);
    await new Promise((r) => setTimeout(r, 6_000));
    const roster = (await other.session.call({ action: "list" })).text;
    assert.doesNotMatch(roster, /:claude|:codex/, roster);
  } finally {
    await other?.session.stop();
    delete process.env.PI_CODING_AGENT_DIR;
    for (const server of servers) server.kill("SIGTERM");
    rmSync(root, { recursive: true, force: true });
  }
});

test("a Codex session whose server started with a bare environment takes its names and scope from its first hook", { timeout: 60_000, skip: process.platform === "win32" }, async () => {
  const root = mkdtempSync("/tmp/pl-hosts-");
  const agentDir = path.join(root, "agent");
  mkdirSync(agentDir, { recursive: true });
  // The server gets nothing (as Codex's plugin servers do); the hook carries the tab's environment.
  const serverEnv = cleanEnv({ PI_CODING_AGENT_DIR: agentDir });
  const tabEnv = { ...serverEnv, FLIGHTDECK_WORKSPACE_NAME: "mistfall", FLIGHTDECK_TAB_NAME: "builder", FLIGHTDECK_TAB_ID: "t9" };
  const server = spawn(process.execPath, [bin, "mcp", "codex"], { cwd: root, stdio: ["pipe", "pipe", "pipe"], env: serverEnv });
  const client = mcpClient(server);
  let other: Awaited<ReturnType<typeof colleague>> | undefined;
  try {
    await client.start();
    await client.request("tools/list");
    await new Promise<void>((resolve) => {
      const child = spawn(process.execPath, [bin, "hook", "SessionStart"], { cwd: root, stdio: ["pipe", "ignore", "inherit"], env: tabEnv });
      child.on("close", () => resolve());
      child.stdin!.end(JSON.stringify({ hook_event_name: "SessionStart", session_id: "thread-7", cwd: root }));
    });
    other = await colleague(agentDir, root);
    await eventually(async () => /• mistfall:builder .*Codex in FlightDeck/.test((await other!.session.call({ action: "list" })).text),
      "named after its FlightDeck tab, and shown as Codex in FlightDeck");
  } finally {
    await other?.session.stop();
    delete process.env.PI_CODING_AGENT_DIR;
    server.kill("SIGTERM");
    rmSync(root, { recursive: true, force: true });
  }
});

test("when a guess gave a Codex session to a spare server, the server its tool calls come through takes it over", { timeout: 60_000, skip: process.platform === "win32" }, async () => {
  const root = mkdtempSync("/tmp/pl-hosts-");
  const agentDir = path.join(root, "agent");
  mkdirSync(agentDir, { recursive: true });
  const env = cleanEnv({ PI_CODING_AGENT_DIR: agentDir, PI_PARLEY_CODEX_BIN: "/nonexistent/codex" });
  // Like Codex's app server: a pre-started spare, then the session's real server, same folder.
  const spare = spawn(process.execPath, [bin, "mcp", "codex"], { cwd: root, stdio: ["pipe", "pipe", "pipe"], env });
  await new Promise((r) => setTimeout(r, 300));
  const real = spawn(process.execPath, [bin, "mcp", "codex"], { cwd: root, stdio: ["pipe", "pipe", "pipe"], env });
  const [spareClient, realClient] = [spare, real].map(mcpClient);
  const hook = (event: string) => new Promise<string>((resolve) => {
    const child = spawn(process.execPath, [bin, "hook", event], { cwd: root, stdio: ["pipe", "pipe", "inherit"], env });
    let out = ""; child.stdout!.on("data", (d) => { out += d; });
    child.on("close", () => resolve(out.trim()));
    child.stdin!.end(JSON.stringify({ hook_event_name: event, session_id: "thread-9", cwd: root }));
  });
  let other: Awaited<ReturnType<typeof colleague>> | undefined;
  try {
    await Promise.all([spareClient.start(), realClient.start()]);
    await Promise.all([spareClient.request("tools/list"), realClient.request("tools/list")]);
    await hook("SessionStart"); // the guess: oldest unclaimed in the folder, the spare
    other = await colleague(agentDir, root);
    const name = `${path.basename(root)}:codex`;
    await eventually(async () => new RegExp(`• ${name} `).test((await other!.session.call({ action: "list" })).text), "the session appears");
    // A message waits (no codex to wake it) in whichever server holds the session.
    await other.session.call({ action: "send", to: name, message: "waiting for you" });
    await new Promise((r) => setTimeout(r, 500));

    // The model's first tool call comes through the real server, naming its thread.
    const status = await realClient.request("tools/call", { name: "parley", arguments: { action: "status" }, _meta: { threadId: "thread-9" } });
    assert.equal(status.result.isError, false, JSON.stringify(status.result));
    assert.match(status.result.content[0].text, new RegExp(`Session: ${name}`));
    // One session, not two; and what the spare held is handed over at the next boundary.
    const roster = (await other.session.call({ action: "list" })).text;
    assert.equal(roster.split("\n").filter((row) => row.startsWith(`• ${name} `)).length, 1, roster);
    let stop = "";
    await eventually(async () => (stop = await hook("Stop")) !== "", "the real server hands the waiting message over");
    assert.match(JSON.parse(stop).reason, /waiting for you/);
  } finally {
    await other?.session.stop();
    delete process.env.PI_CODING_AGENT_DIR;
    for (const server of [spare, real]) server.kill("SIGTERM");
    rmSync(root, { recursive: true, force: true });
  }
});
