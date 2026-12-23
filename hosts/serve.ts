// One host session's Parley: an MCP server for the host's agent, the hosted
// Parley session behind it, and the hook endpoint that tells it when the
// agent is working and lets it hand over messages at turn boundaries.
//
// Each host says how it identifies its session and how a message can wake an
// idle agent; everything else is shared.
import { basename, join } from "node:path";
import { getAgentDirPath, getParleyDirPath } from "../broker/paths.ts";
import { askSiblingToRelease, hostProcess, RELEASE_EVENT, serveControl, takeEarlySessionId, type HookRequest, type HookResponse } from "./control.ts";
import { createHostedSession, type Delivery } from "./hosted-session.ts";
import { PASS_THROUGH_ENV } from "./connect.ts";
import { serveMcp } from "./mcp.ts";

export interface Host {
  /** "claude", "codex": names state folders and the default session name. */
  readonly id: string;
  readonly version: string;
  /** The host's session identity, if it can be known at startup. */
  initialSessionId(): string | undefined;
  /** The project directory the host session works in. */
  cwd(): string;
  /** Put a message in front of the agent now, starting a turn if it's idle.
   * Resolves true when the host accepted it. */
  wake?(text: string, session: { sessionId: string }): Promise<boolean>;
  /** Hook output that hands pending text to the agent at a turn boundary. */
  hookOutput(event: string, text: string): Record<string, unknown> | undefined;
  /** MCP capabilities beyond tools. */
  readonly capabilities?: Record<string, unknown>;
  /** Where the session lives, as a person would say it. */
  app(env: NodeJS.ProcessEnv): string;
  /** Whether this server's host process serves many sessions (an app server). Its hooks then
   * run with that server's environment, not the session's, so it names nothing. */
  sharedParent?(): boolean;
  /** The host session a tool call comes from, when the host says (Codex: _meta.threadId). */
  sessionOfCall?(meta: Record<string, unknown> | undefined): string | undefined;
}

/** A Pi session that started this host passes its own Parley identity down;
 * the host's session is someone else and must not borrow it. */
function forgetInheritedIdentity(env: NodeJS.ProcessEnv) {
  for (const key of Object.keys(env)) {
    if (key === "PI_PARLEY_SESSION_ID" || key === "PI_PARLEY_STABLE_ID" || key.startsWith("PI_SUBAGENT_") || key === "PI_CLIENT_SESSION_ID") delete env[key];
  }
}

function defaultName(host: Host, cwd: string, env: NodeJS.ProcessEnv): string {
  const workspace = env.FLIGHTDECK_WORKSPACE_NAME?.trim();
  const tab = env.FLIGHTDECK_TAB_NAME?.trim();
  if (workspace && tab) return `${workspace}:${tab}`;
  return `${basename(cwd) || "home"}:${host.id}`;
}

const BOUNDARY_EVENTS = new Set(["UserPromptSubmit", "PostToolUse", "Stop"]);

export async function serveHost(host: Host): Promise<void> {
  // MCP owns stdout; anything else goes to the host's log.
  console.log = (...args: unknown[]) => console.error(...args);
  forgetInheritedIdentity(process.env);
  const hostPid = hostProcess().pid;
  const cwd = host.cwd();

  // The host session this server serves: from the host at startup (Claude),
  // or from the first hook (Codex). A server no session ever claims (a health
  // check, an app server's spare) never joins Parley.
  let sessionId = host.initialSessionId() ?? takeEarlySessionId(hostPid, cwd);
  // Messages the host couldn't take straight away, oldest first.
  const pending: Delivery[] = [];
  // Where a wake goes: the host session the latest hook spoke for.
  let wakeTarget = sessionId;
  const deliver = (delivery: Delivery) => {
    if (delivery.wake && host.wake && wakeTarget) {
      void host.wake(delivery.text, { sessionId: wakeTarget }).then((accepted) => { if (!accepted) pending.push(delivery); });
      return;
    }
    pending.push(delivery);
  };
  // What a turn boundary hands over. A message that may not wake the session (the person's
  // inboundTrigger) waits for the person's next prompt: at the end of a turn it would start more work.
  const takePending = (event: string) => {
    const due = pending.filter((delivery) => delivery.wake || event === "UserPromptSubmit");
    pending.splice(0, pending.length, ...pending.filter((delivery) => !due.includes(delivery)));
    return due.map((delivery) => delivery.text).join("\n\n---\n\n");
  };

  const agentDir = getAgentDirPath(process.env);
  const newSession = () => createHostedSession({
    cwd,
    defaultName: () => defaultName(host, cwd, process.env),
    app: () => host.app(process.env),
    stateFile: (id) => join(getParleyDirPath(agentDir), "hosts", host.id, `${id.replace(/[^A-Za-z0-9_.-]/g, "_")}.jsonl`),
    deliver,
  });
  let session = await newSession();
  // Leave Parley as this session, ready to serve another. What was held for it is returned.
  const leave = async () => {
    const leaving = session;
    const held = pending.splice(0);
    const texts = (wake: boolean) => held.filter((delivery) => delivery.wake === wake).map((delivery) => delivery.text);
    const handed = { pending: texts(true), waiting: texts(false) };
    session = await newSession();
    sessionId = undefined;
    wakeTarget = undefined;
    control.unclaim();
    if (leaving.started()) await leaving.stop().catch(() => {});
    return handed;
  };
  const join_ = (id: string) => {
    sessionId ??= id;
    control.claim(sessionId);
    void session.begin(sessionId);
  };

  const onHook = async ({ event, payload, hostEnv }: HookRequest): Promise<HookResponse> => {
    const hookSession = typeof payload.session_id === "string" && payload.session_id ? payload.session_id : undefined;
    // A sibling server is the session's real one (the host's tool calls say so): step back,
    // handing over what we were holding for it.
    if (event === RELEASE_EVENT) {
      if (!hookSession || hookSession !== sessionId) return {};
      return { output: { released: true, ...await leave() } };
    }
    // Under an app server, another session's hook can come here when nothing else serves it.
    // This session mustn't take its turns, wake it, or hand it messages.
    if (sharedParent && sessionId && hookSession && hookSession !== sessionId) return {};
    // Before joining, take the session's names and scope from its hook, where ours came bare.
    if (!session.started() && hostEnv && !sharedParent) {
      for (const [key, value] of Object.entries(hostEnv)) if (PASS_THROUGH_ENV.includes(key as never) && !process.env[key]) process.env[key] = value;
    }
    if (hookSession) {
      wakeTarget = hookSession;
      if (!session.started()) join_(hookSession);
    }
    if (event === "UserPromptSubmit") session.setBusy(true);
    if (event === "Stop") session.setBusy(false);
    const text = BOUNDARY_EVENTS.has(event) ? takePending(event) : "";
    if (!text) return {};
    const output = host.hookOutput(event, text);
    if (output && event === "Stop") session.setBusy(true);
    return output ? { output } : {};
  };
  const sharedParent = host.sharedParent?.() ?? false;
  const control = serveControl(hostPid, cwd, onHook);
  // A hook that ran before this server listened leaves the session's id. It may be leaving it
  // right now, having just found nobody here: look again once it has had time to.
  const joinEarly = () => {
    const early = sessionId ? undefined : takeEarlySessionId(hostPid, cwd);
    if (early) { wakeTarget ??= early; join_(early); }
  };
  if (sessionId) join_(sessionId);
  else { joinEarly(); setTimeout(joinEarly, 1_000).unref(); }

  // The host's tool calls name their session exactly (Codex); a guess from an earlier hook may
  // have given it to a sibling server, which then hands it over.
  // One at a time: calls made together must not each switch the server.
  let switching: Promise<void> = Promise.resolve();
  const callSession = (meta: Record<string, unknown> | undefined): Promise<void> => {
    const exact = host.sessionOfCall?.(meta);
    if (!exact) return Promise.resolve();
    const switched = switching.then(() => serve(exact));
    switching = switched.catch(() => {});
    return switched;
  };
  const serve = async (exact: string) => {
    if (session.started() && sessionId === exact) { wakeTarget = exact; return; }
    // Hooks came first and said another session of the same folder. The host starts a server for
    // each session, so the one calling is this server's.
    if (session.started()) await leave();
    wakeTarget = exact;
    const handed = await askSiblingToRelease(hostPid, exact);
    for (const text of (handed?.output?.pending as string[] | undefined) ?? []) pending.push({ text, wake: true, customType: "parley_message" });
    for (const text of (handed?.output?.waiting as string[] | undefined) ?? []) pending.push({ text, wake: false, customType: "parley_message" });
    sessionId = exact;
    control.claim(exact);
    await session.begin(exact);
  };
  serveMcp(() => [{ ...session.tool, call: async (args, signal, meta) => { await callSession(meta); return session.call(args, signal); } }], {
    name: "parley",
    version: host.version,
    instructions: "Parley: conversations with other agent sessions (Pi, Oh My Pi, Claude Code, Codex), on this computer and linked ones. Use the parley tool to list, send, ask and reply.",
    ...(host.capabilities ? { capabilities: host.capabilities } : {}),
    onClose: () => void shutdown(),
  });

  let stopping = false;
  async function shutdown() {
    if (stopping) return;
    stopping = true;
    control.close();
    if (session.started()) await session.stop().catch(() => {});
    process.exit(0);
  }
  process.on("SIGTERM", () => void shutdown());
  process.on("SIGINT", () => void shutdown());
}
