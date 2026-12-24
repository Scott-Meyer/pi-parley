// pi-parley/host, through the boundary an application embedding Parley uses: several
// hosted sessions in one process, deliveries the application may refuse, the model
// boundary (context), and a bundle with no Parley files beside it.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { constants, copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createHostedSession, type Delivery, type DeliveryOutcome, type HostedSession } from "./host.ts";

const repo = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

async function eventually(check: () => Promise<boolean> | boolean, what: string, timeoutMs = 20_000): Promise<void> {
  const until = Date.now() + timeoutMs;
  for (;;) {
    if (await check()) return;
    if (Date.now() > until) throw new Error(`timed out: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
}

/** A computer of its own, and an app on it that hosts sessions in this process. */
function app() {
  const root = mkdtempSync("/tmp/pl-host-");
  const previous = { ...process.env };
  for (const key of Object.keys(process.env)) if (key.startsWith("PI_PARLEY_") || key.startsWith("FLIGHTDECK_")) delete process.env[key];
  process.env.PI_CODING_AGENT_DIR = path.join(root, "agent");
  const sessions: HostedSession[] = [];
  const inboxes = new Map<string, Delivery[]>();
  const host = async (name: string, options: { deliver?: (delivery: Delivery) => DeliveryOutcome | Promise<DeliveryOutcome> | void; env?: Record<string, string | undefined>; messagingOnly?: boolean } = {}) => {
    const inbox: Delivery[] = [];
    inboxes.set(name, inbox);
    const session = await createHostedSession({
      cwd: root,
      defaultName: () => name,
      app: () => "Test App",
      stateFile: (id) => path.join(root, "state", `${id}.jsonl`),
      publishSessionEnv: false,
      ...(options.env ? { env: options.env } : {}),
      ...(options.messagingOnly ? { messagingOnly: true } : {}),
      deliver: (delivery) => {
        const outcome = options.deliver?.(delivery);
        if (!outcome || ("accepted" in outcome && outcome.accepted)) inbox.push(delivery);
        return outcome;
      },
    });
    sessions.push(session);
    return session;
  };
  const listed = async (session: HostedSession) => (await session.call({ action: "list" })).text;
  const cleanup = async () => {
    for (const session of sessions) await session.stop().catch(() => {});
    for (const key of Object.keys(process.env)) if (!(key in previous)) delete process.env[key];
    Object.assign(process.env, previous);
    rmSync(root, { recursive: true, force: true });
  };
  return { root, host, listed, inbox: (name: string) => inboxes.get(name) ?? [], cleanup };
}

const rows = (text: string, name: string) => text.split("\n").filter((row) => row.startsWith(`• ${name} `)).length;

test("sessions hosted in one process each keep the identity they began with, even when the process inherited one", { timeout: 60_000, skip: process.platform === "win32" }, async () => {
  const { host, listed, inbox, cleanup } = app();
  // The process was started with an identity of its own; neither session takes it.
  process.env.PI_PARLEY_STABLE_ID = "inherited-identity";
  try {
    const alpha = await host("alpha", { env: {} });
    // These two read the process environment, inherited identity and all. Had either taken
    // it, they'd be one identity, knocking each other off the broker.
    const beta = await host("beta");
    const gamma = await host("gamma");
    await alpha.begin("alpha-session");
    await beta.begin("beta-session");
    await gamma.begin("gamma-session");
    await eventually(async () => {
      const seen = await listed(alpha);
      return rows(seen, "beta") === 1 && rows(seen, "gamma") === 1 && rows(await listed(beta), "gamma") === 1;
    }, "each lists the others, once");
    assert.equal(process.env.PI_PARLEY_SESSION_ID, undefined, "neither writes its id into the process environment");

    const ask = await alpha.call({ action: "ask", to: "beta", message: "are you there?", blocking: false });
    assert.equal(ask.isError, false, ask.text);
    await eventually(() => inbox("beta").some((delivery) => /are you there\?/.test(delivery.text)), "beta gets the ask");
    const asked = inbox("beta").find((delivery) => /are you there\?/.test(delivery.text))!;
    assert.equal(asked.customType, "parley_message");
    assert.equal((asked.details as { from?: { name?: string; app?: string } }).from?.name, "alpha", "the delivery says who it's from");
    assert.equal((asked.details as { from?: { app?: string } }).from?.app, "Test App");
    const reply = await beta.call({ action: "reply", message: "here" });
    assert.equal(reply.isError, false, reply.text);
    assert.ok(reply.details, "tool results carry Parley's structured details");
    await eventually(() => inbox("alpha").some((delivery) => /here/.test(delivery.text)), "alpha gets the answer");

    // One leaving doesn't take the other with it.
    await alpha.stop();
    await eventually(async () => rows(await listed(beta), "alpha") === 0, "alpha has left");
    assert.match((await beta.call({ action: "status" })).text, /Connected: Yes/);
    assert.equal(process.env.PI_PARLEY_STABLE_ID, "inherited-identity", "and nothing restored or rewrote the process environment");
    assert.equal(process.env.PI_PARLEY_SESSION_ID, undefined);
  } finally {
    await cleanup();
  }
});

test("a session the host replaces keeps its identity, names and history", { timeout: 60_000, skip: process.platform === "win32" }, async () => {
  const { host, listed, inbox, cleanup } = app();
  try {
    const alpha = await host("alpha", { env: {} });
    await alpha.begin("alpha-session");
    let beta = await host("beta", { env: {} });
    await beta.begin("beta-session");
    await eventually(async () => rows(await listed(alpha), "beta") === 1, "alpha sees beta");
    assert.equal((await alpha.call({ action: "ask", to: "beta", message: "first question", blocking: false })).isError, false);
    await eventually(() => inbox("beta").some((delivery) => /first question/.test(delivery.text)), "beta gets it");

    // The person renamed the chat; then the application rebuilds beta's agent: the old session
    // stops, and a new one begins with the same id and the chat's original default name.
    beta.setName("beta-renamed");
    await eventually(async () => rows(await listed(alpha), "beta-renamed") === 1, "alpha sees the new name");
    await beta.stop();
    beta = await host("beta", { env: {} });
    await beta.begin("beta-session");
    await eventually(async () => rows(await listed(alpha), "beta-renamed") === 1 && rows(await listed(alpha), "beta") === 0,
      `beta is back, once, under the name it was given: ${await listed(alpha)}`);
    assert.equal(beta.name(), "beta-renamed", "the rename came back from its history");
    // The question it was asked before is still the one it answers.
    const reply = await beta.call({ action: "reply", message: "answer after the rebuild" });
    assert.equal(reply.isError, false, reply.text);
    await eventually(() => inbox("alpha").some((delivery) => /answer after the rebuild/.test(delivery.text)), "the answer reaches alpha");
  } finally {
    await cleanup();
  }
});

test("a delivery the host refuses isn't counted as shown: Parley offers it again until the host takes it, once", { timeout: 60_000, skip: process.platform === "win32" }, async () => {
  const { host, listed, inbox, cleanup } = app();
  try {
    let refusing = true;
    const offered: string[] = [];
    const alpha = await host("alpha", { env: {} });
    const beta = await host("beta", {
      env: {},
      deliver: (delivery) => {
        offered.push(delivery.text);
        return refusing ? { accepted: false, reason: "the chat is paused" } : { accepted: true };
      },
    });
    await alpha.begin("alpha-session");
    await beta.begin("beta-session");
    await eventually(async () => rows(await listed(alpha), "beta") === 1, "alpha sees beta");
    await alpha.call({ action: "send", to: "beta", message: "while you were paused", blocking: false });
    await eventually(() => offered.length >= 2, "Parley offers it again after the refusal");
    assert.equal(inbox("beta").length, 0, "nothing was accepted yet");

    // The host decides what its model sees; context() hands back exactly what it was given.
    const transcript = [{ role: "user", content: "carry on", timestamp: Date.now() }];
    assert.deepEqual(await beta.context(transcript), transcript);

    // Once the host takes it, it's taken once and not offered again.
    refusing = false;
    await eventually(() => inbox("beta").length === 1, "the host takes it");
    const taken = offered.length;
    await new Promise((resolve) => setTimeout(resolve, 2500));
    assert.equal(offered.length, taken, "not offered again once taken");
    assert.equal(inbox("beta").length, 1);
  } finally {
    await cleanup();
  }
});

test("an application bundles pi-parley/host into one file and runs Parley's broker from it, with nothing beside it but the lock addon", { timeout: 120_000, skip: process.platform === "win32" }, async () => {
  const { build } = await import("esbuild");
  const { parleyBundleDefine } = await import("./bundle-define.mjs");
  const root = mkdtempSync("/tmp/pl-host-bundle-");
  try {
    const appDir = path.join(root, "app");
    mkdirSync(appDir);
    const entry = path.join(root, "entry.ts");
    writeFileSync(entry, `
import path from "node:path";
import { fileURLToPath } from "node:url";
import { configureParleyHost, createHostedSession, runBroker } from ${JSON.stringify(path.join(repo, "hosts", "host.ts"))};
const self = fileURLToPath(import.meta.url);
const dir = path.dirname(self);
configureParleyHost({
  brokerLauncher: { command: process.execPath, args: [self, "--parley-broker"] },
  startupLock: false,
  lockAddon: path.join(dir, "lock.node"),
});
if (process.argv.includes("--parley-broker")) {
  await runBroker();
} else {
  const inbox = [];
  const make = async (name) => {
    const session = await createHostedSession({ cwd: dir, defaultName: () => name, stateFile: (id) => path.join(dir, id + ".jsonl"), env: {}, publishSessionEnv: false, deliver: (d) => { inbox.push([name, d.text]); } });
    await session.begin(name + "-session");
    return session;
  };
  const one = await make("one"), two = await make("two");
  // This computer remembers another one to link with, and this app ships no link keeper.
  console.log("LINK", (await one.call({ action: "link" })).text);
  for (let i = 0; i < 100 && !/• two /.test((await one.call({ action: "list" })).text); i++) await new Promise((r) => setTimeout(r, 150));
  await one.call({ action: "send", to: "two", message: "from the bundle" });
  for (let i = 0; i < 100 && !inbox.some(([to, text]) => to === "two" && text.includes("from the bundle")); i++) await new Promise((r) => setTimeout(r, 150));
  console.log(inbox.some(([to, text]) => to === "two" && text.includes("from the bundle")) ? "DELIVERED" : "MISSING");
  await one.stop(); await two.stop();
  process.exit(0);
}
`);
    await build({
      entryPoints: [entry], outfile: path.join(appDir, "app.mjs"), bundle: true, platform: "node", format: "esm", target: "node20",
      define: parleyBundleDefine(),
      banner: { js: 'import { createRequire as __appRequire } from "node:module"; const require = __appRequire(import.meta.url);' },
      logLevel: "warning",
    });
    // The lock addon is the only file shipped beside the bundle.
    const addonDir = path.dirname(createRequire(import.meta.url).resolve("fs-native-extensions"));
    copyFileSync(path.join(addonDir, "prebuilds", `${process.platform}-${process.arch}`, "fs-native-extensions.node"), path.join(appDir, "lock.node"));

    // A GUI app: its runtime isn't called node, and node isn't on its PATH.
    const runtime = path.join(appDir, "app-runtime");
    copyFileSync(process.execPath, runtime, constants.COPYFILE_FICLONE);
    const parleyHome = path.join(root, "home", ".pi", "agent", "parley");
    mkdirSync(parleyHome, { recursive: true });
    writeFileSync(path.join(parleyHome, "links.json"), JSON.stringify({ version: 1, discover: false, hosts: [{ destination: "somewhere", via: "added" }] }));
    const env = { ...process.env, HOME: path.join(root, "home"), PATH: "/nonexistent", PI_CODING_AGENT_DIR: path.join(root, "agent"), PI_PARLEY_LINK_BY_DEFAULT: "0" };
    for (const key of Object.keys(env)) if (key.startsWith("FLIGHTDECK_") || key === "PI_PARLEY_SCOPE_ID") delete env[key];
    const child = spawn(runtime, [path.join(appDir, "app.mjs")], { cwd: appDir, env, stdio: ["ignore", "pipe", "pipe"] });
    let out = "", err = "";
    child.stdout.on("data", (chunk) => { out += chunk; });
    child.stderr.on("data", (chunk) => { err += chunk; });
    const code = await new Promise<number | null>((resolve) => child.on("close", resolve));
    assert.equal(code, 0, err);
    assert.match(out, /DELIVERED/, `${out}\n${err}`);
    assert.match(out, /LINK Couldn't reach Parley's link keeper: .+/, "a keeper that can't start is said, not fatal");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("with several asks open, a bare reply answers the one the host most recently took, without context()", { timeout: 60_000, skip: process.platform === "win32" }, async () => {
  const { host, listed, inbox, cleanup } = app();
  try {
    const alpha = await host("alpha", { env: {} });
    const gamma = await host("gamma", { env: {} });
    const beta = await host("beta", { env: {} });
    for (const [session, id] of [[alpha, "alpha-session"], [gamma, "gamma-session"], [beta, "beta-session"]] as const) await session.begin(id);
    await eventually(async () => rows(await listed(beta), "alpha") === 1 && rows(await listed(beta), "gamma") === 1, "beta sees both");

    // Beta takes alpha's question in one turn...
    await alpha.call({ action: "ask", to: "beta", message: "alpha's question", blocking: false });
    await eventually(() => inbox("beta").some((delivery) => /alpha's question/.test(delivery.text)), "beta takes alpha's question");
    beta.setBusy(true); beta.setBusy(false);
    // ...and gamma's in the next, and answers without saying which.
    await gamma.call({ action: "ask", to: "beta", message: "gamma's question", blocking: false });
    await eventually(() => inbox("beta").some((delivery) => /gamma's question/.test(delivery.text)), "beta takes gamma's question");
    beta.setBusy(true);
    const reply = await beta.call({ action: "reply", message: "answering the latest" });
    assert.equal(reply.isError, false, reply.text);
    await eventually(() => inbox("gamma").some((delivery) => /answering the latest/.test(delivery.text)), "gamma gets the answer");
    assert.equal(inbox("alpha").some((delivery) => /answering the latest/.test(delivery.text)), false, "not alpha");
  } finally {
    await cleanup();
  }
});

test("a delivery carries what to show a person: the colleague's words, and the message they answer", { timeout: 60_000, skip: process.platform === "win32" }, async () => {
  const { host, listed, inbox, cleanup } = app();
  try {
    const alpha = await host("alpha", { env: {} });
    const beta = await host("beta", { env: {} });
    await alpha.begin("alpha-session");
    await beta.begin("beta-session");
    await eventually(async () => rows(await listed(alpha), "beta") === 1, "alpha sees beta");
    await alpha.call({ action: "ask", to: "beta", message: "Which port does the dev server use?", blocking: false });
    await eventually(() => inbox("beta").length > 0, "beta gets the ask");
    const asked = inbox("beta")[0]!;
    assert.equal(asked.display?.text, "Which port does the dev server use?");
    assert.match(asked.text, /\*\*From alpha\*\*/, "the model still gets the full envelope");
    await beta.call({ action: "reply", message: "8043" });
    await eventually(() => inbox("alpha").some((delivery) => delivery.display?.text === "8043"), "alpha gets the answer");
    const answer = inbox("alpha").find((delivery) => delivery.display?.text === "8043")!;
    assert.equal(answer.display?.inReplyTo, "Which port does the dev server use?");
  } finally {
    await cleanup();
  }
});

test("a message taken while another is being answered doesn't take over a bare reply: the model is asked which", { timeout: 60_000, skip: process.platform === "win32" }, async () => {
  const { host, listed, inbox, cleanup } = app();
  try {
    const alpha = await host("alpha", { env: {} });
    const gamma = await host("gamma", { env: {} });
    const beta = await host("beta", { env: {} });
    for (const [session, id] of [[alpha, "alpha-session"], [gamma, "gamma-session"], [beta, "beta-session"]] as const) await session.begin(id);
    await eventually(async () => rows(await listed(beta), "alpha") === 1 && rows(await listed(beta), "gamma") === 1, "beta sees both");
    // Beta is working on alpha's question when gamma's arrives; the host queues gamma's.
    await alpha.call({ action: "ask", to: "beta", message: "alpha's question", blocking: false });
    await eventually(() => inbox("beta").some((delivery) => /alpha's question/.test(delivery.text)), "beta takes alpha's question");
    beta.setBusy(true);
    await gamma.call({ action: "ask", to: "beta", message: "gamma's question", blocking: false });
    await eventually(() => inbox("beta").some((delivery) => /gamma's question/.test(delivery.text)), "the host takes gamma's too");
    const bare = await beta.call({ action: "reply", message: "meant for alpha" });
    assert.equal(bare.isError, true, `a bare reply doesn't guess: ${bare.text}`);
    assert.match(bare.text, /alpha/); assert.match(bare.text, /gamma/);
    await new Promise((resolve) => setTimeout(resolve, 500));
    assert.equal([...inbox("alpha"), ...inbox("gamma")].some((delivery) => /meant for alpha/.test(delivery.text)), false, "nobody got it");
    const askedRef = /Message: (#\d+)/.exec(inbox("beta").find((delivery) => /alpha's question/.test(delivery.text))!.text)?.[1];
    assert.ok(askedRef);
    const explicit = await beta.call({ action: "reply", replyTo: askedRef, message: "meant for alpha" });
    assert.equal(explicit.isError, false, explicit.text);
    await eventually(() => inbox("alpha").some((delivery) => /meant for alpha/.test(delivery.text)), "with replyTo, alpha gets it");
  } finally {
    await cleanup();
  }
});

test("a message the host turns down after a while, mid-turn, is offered again during that turn, no sooner than the host asked", { timeout: 60_000, skip: process.platform === "win32" }, async () => {
  const { host, listed, inbox, cleanup } = app();
  try {
    const offered: number[] = [];
    const alpha = await host("alpha", { env: {} });
    const beta = await host("beta", { env: {}, deliver: async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
      offered.push(Date.now());
      return offered.length === 1 ? { accepted: false, reason: "too many messages", retryAfterMs: 4_000 } : { accepted: true };
    } });
    await alpha.begin("alpha-session"); await beta.begin("beta-session");
    await eventually(async () => rows(await listed(alpha), "beta") === 1, "alpha sees beta");
    beta.setBusy(true);
    await alpha.call({ action: "send", to: "beta", message: "while you work" });
    await eventually(() => offered.length === 2, "offered again while beta is still busy");
    assert.ok(offered[1]! - offered[0]! >= 4_000, `waited ${offered[1]! - offered[0]!}ms`);
    await new Promise((resolve) => setTimeout(resolve, 2_500));
    assert.equal(offered.length, 2, "taken once");
  } finally {
    await cleanup();
  }
});

test("a message the host took isn't offered again in this process when its history can't be saved", { timeout: 60_000, skip: process.platform === "win32" }, async () => {
  const { root, host, listed, cleanup } = app();
  const file = path.join(root, "state", "beta-session.jsonl");
  try {
    for (const answer of [(): DeliveryOutcome => ({ accepted: true }), async (): Promise<DeliveryOutcome> => ({ accepted: true })]) {
      const taken: string[] = [];
      const alpha = await host("alpha", { env: {} });
      const beta = await host("beta", { env: {}, deliver: (delivery) => {
        if (delivery.customType === "parley_message") {
          taken.push(delivery.text);
          rmSync(file, { force: true, recursive: true });
          mkdirSync(file, { recursive: true }); // Appending to it now fails.
        }
        return answer();
      } });
      await alpha.begin("alpha-session"); await beta.begin("beta-session");
      await eventually(async () => rows(await listed(alpha), "beta") === 1, "alpha sees beta");
      await alpha.call({ action: "send", to: "beta", message: "only once" });
      await eventually(() => taken.length > 0, "beta takes it");
      await new Promise((resolve) => setTimeout(resolve, 3_500));
      assert.equal(taken.length, 1);
      assert.match((await beta.call({ action: "status" })).text, /history was not fully persisted/, "and the session says so");
      await alpha.stop(); await beta.stop();
      rmSync(file, { force: true, recursive: true });
    }
  } finally {
    await cleanup();
  }
});

test("a messaging-only session's tool has no linking or project opening, and refuses them when asked anyway", { timeout: 60_000, skip: process.platform === "win32" }, async () => {
  const { host, listed, inbox, cleanup } = app();
  try {
    const whole = await host("whole", { env: {} });
    const only = await host("only", { env: {}, messagingOnly: true });
    const fields = (session: HostedSession) => Object.keys(session.tool.inputSchema.properties as object);
    const gone = fields(whole).filter((field) => !fields(only).includes(field)).sort();
    assert.deepEqual(gone, ["discover", "focus", "host", "openProjectPaneIfMissing", "recheck"]);
    assert.doesNotMatch(JSON.stringify(only.tool), /unlink|over SSH/);
    assert.match(JSON.stringify(whole.tool), /unlink/);
    await whole.begin("whole-session"); await only.begin("only-session");
    await eventually(async () => rows(await listed(only), "whole") === 1, "they see each other");
    for (const args of [{ action: "link", host: "box" }, { action: "unlink", host: "box" }, { action: "send", cwd: "/tmp", message: "hi", openProjectPaneIfMissing: true }]) {
      const refused = await only.call(args);
      assert.equal(refused.isError, true, refused.text);
      assert.match(refused.text, /Nothing was done/);
    }
    assert.equal((await only.call({ action: "send", to: "whole", message: "still here" })).isError, false);
    await eventually(() => inbox("whole").some((delivery) => /still here/.test(delivery.text)), "messages still arrive");
  } finally {
    await cleanup();
  }
});

test("a call with a field the tool doesn't have sends nothing and says which field was meant", { timeout: 60_000, skip: process.platform === "win32" }, async () => {
  const { host, listed, inbox, cleanup } = app();
  try {
    const alpha = await host("alpha", { env: {} });
    const beta = await host("beta", { env: {} });
    await alpha.begin("alpha-session"); await beta.begin("beta-session");
    await eventually(async () => rows(await listed(alpha), "beta") === 1, "alpha sees beta");
    const refused = await alpha.call({ action: "send", to: "beta", message: "#1", text: "the real answer" });
    assert.equal(refused.isError, true);
    assert.match(refused.text, /'text' \(use 'message'\).*Nothing was done/);
    // A model that fills in every field may add an empty one of its own.
    assert.equal((await alpha.call({ action: "send", to: "beta", message: "the real answer", note: "" })).isError, false);
    await eventually(() => inbox("beta").length > 0, "the corrected call arrives");
    assert.equal(inbox("beta").length, 1);
    assert.match(inbox("beta")[0]!.text, /the real answer/);
  } finally {
    await cleanup();
  }
});

test("a question ends by saying how to answer it; a message that needs no answer doesn't", { timeout: 60_000, skip: process.platform === "win32" }, async () => {
  const { host, listed, inbox, cleanup } = app();
  try {
    const alpha = await host("alpha", { env: {} });
    const beta = await host("beta", { env: {} });
    await alpha.begin("alpha-session"); await beta.begin("beta-session");
    await eventually(async () => rows(await listed(alpha), "beta") === 1, "alpha sees beta");
    await alpha.call({ action: "send", to: "beta", message: "the docs are updated" });
    await eventually(() => inbox("beta").length === 1, "the message arrives");
    assert.doesNotMatch(inbox("beta")[0]!.text, /parley tool/);
    await alpha.call({ action: "ask", to: "beta", message: "why three?", blocking: false });
    await eventually(() => inbox("beta").length === 2, "the question arrives");
    const how = /can't see this window\. Answer with the parley tool: action reply, replyTo (#\d+)\.$/.exec(inbox("beta")[1]!.text);
    assert.ok(how, inbox("beta")[1]!.text);
    assert.equal((await beta.call({ action: "reply", replyTo: how[1], message: "the provider locks the card" })).isError, false);
    await eventually(() => inbox("alpha").some((delivery) => /locks the card/.test(delivery.text)), "answering that way reaches the one who asked");
    assert.doesNotMatch(inbox("alpha").at(-1)!.text, /parley tool/, "an answer isn't a question");
  } finally {
    await cleanup();
  }
});
