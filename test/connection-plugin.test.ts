import { test } from "node:test";
import assert from "node:assert/strict";
import { Credential, Integration, type Plugin } from "@opencode/plugin";
import plugin from "../src/plugin.ts";
import type { RouterContext } from "../src/connections.ts";

type HttpEvent = Parameters<Parameters<Plugin.Context["session"]["hook"]>[1]>[0];
type RequestEvent = Extract<HttpEvent, { request: Request }>;
type ResponseEvent = Extract<HttpEvent, { response: Response }>;
type RetryEvent = Extract<HttpEvent, { decision: unknown }>;
type HandshakeEvent = { sessionID: string; kind: string; agent: string; model: { providerID: string; id: string }; url: string; headers: Record<string, string> };
type StatusResult = { cutoff: number; nextConnection: string; pinnedSessions: number; connectionID: string | null; cooldowns: Record<string, number> };

async function fixture(secondKey = false) {
  const values = new Map<string, Parameters<RouterContext["storage"]["set"]>[1]>();
  const hooks: string[] = [];
  let request: ((event: RequestEvent) => void | Promise<void>) | undefined;
  let response: ((event: ResponseEvent) => void | Promise<void>) | undefined;
  let retry: ((event: RetryEvent) => void | Promise<void>) | undefined;
  let handshake: ((event: HandshakeEvent) => void | Promise<void>) | undefined;
  let status: ((input: { sessionID?: string }) => Promise<unknown>) | undefined;
  let capabilities: (() => Promise<unknown>) | undefined;
  let pool: (() => Promise<unknown>) | undefined;
  let outputSchema: { properties: Record<string, unknown>; required: string[] } | undefined;
  let resolves = 0;
  const ctx = {
    options: { enabled: true },
    rpc: { register: async (definition: { methods: { capabilities: { output: typeof outputSchema } } }, handlers: { status: typeof status; capabilities: typeof capabilities; pool: typeof pool }) => { outputSchema = definition.methods.capabilities.output; status = handlers.status; capabilities = handlers.capabilities; pool = handlers.pool; } },
    storage: { get: async (key: string) => values.get(key), set: async (key: string, value: Parameters<RouterContext["storage"]["set"]>[1]) => { values.set(key, value); } },
    integration: {
      get: async () => ({ data: { connections: [
        { type: "credential", id: "d", label: "OpenCode Go", method: "oauth" },
        { type: "credential", id: "s", label: "OpenCode Go 2", method: secondKey ? "key" : "oauth" },
      ] } }),
      connection: {
        active: async () => ({ type: "credential", id: "s", method: "oauth", label: "OpenCode Go 2" }),
        resolve: async (c: { id: string }) => { resolves++; return secondKey && c.id === "s" ? Credential.Key.make({ type: "key", key: "saved-key" }) : Credential.OAuth.make({ type: "oauth", methodID: Integration.MethodID.make("device"), access: `access-${c.id}`,
          refresh: "native", expires: Date.now() + 3600_000, metadata: { orgID: `org-${c.id}`, server: "https://opencode.ai/console" } }); },
      },
    },
    credential: { activate: async () => { throw new Error("Global activation is forbidden"); } },
    session: {
      get: async ({ sessionID }: { sessionID: string }) => ({ time: { created: sessionID === "old" ? 1 : Date.now() + 1000 } }),
      hook: async (name: string, handler: (...args: never[]) => void | Promise<void>, scope: { providerID: string }) => {
        hooks.push(name);
        assert.deepEqual(scope, { providerID: "opencode-go" });
        if (name === "http.request") request = handler as (event: RequestEvent) => void | Promise<void>;
        if (name === "http.response") response = handler as (event: ResponseEvent) => void | Promise<void>;
        if (name === "retry") retry = handler as (event: RetryEvent) => void | Promise<void>;
        if (name === "experimental.ws.handshake") handshake = handler as (event: HandshakeEvent) => void | Promise<void>;
      },
    },
  };
  // This fake supplies precisely the capabilities setup uses, not a running native host.
  await plugin.setup(ctx as unknown as Plugin.Context);
  assert.ok(request);
  assert.ok(response);
  assert.ok(status);
  assert.ok(capabilities);
  assert.ok(pool);
  return { hooks, call: request, respond: response, retry: async (event: RetryEvent) => { await retry?.(event); }, handshake: async (event: HandshakeEvent) => { await handshake?.(event); }, status, capabilities, pool, outputSchema, resolves: () => resolves };
}

function responseEvent(sessionID: string, statusCode: number, retryAfter?: string, providerID = "opencode-go") {
  const headers: Record<string, string> = {};
  if (retryAfter !== undefined) headers["retry-after"] = retryAfter;
  return {
    sessionID, kind: "primary", agent: "build", model: { providerID, id: "unchanged-model" },
    request: new Request("https://opencode.ai/inference/go/openai/v1/chat/completions?original=1", { method: "POST", body: "original body" }),
    response: new Response("upstream-body", { status: statusCode, headers }),
  } as ResponseEvent;
}
function event(sessionID: string, kind: "primary" | "title" | "compaction" | "generate" = "primary", providerID = "opencode-go") {
  return {
    sessionID, kind, agent: "build", model: { providerID, id: "unchanged-model" },
    request: new Request("https://opencode.ai/inference/go/openai/v1/chat/completions?original=1", {
      method: "POST", body: "original body", headers: { authorization: "Bearer active-secondary", "x-opencode-org-id": "active-org",
        "x-opencode-session": "original-affinity", "x-other": "keep", "content-type": "application/json" },
    }),
  } as RequestEvent;
}

function retryEvent(sessionID: string, status: number, providerID = "opencode-go"): RetryEvent {
  return { sessionID, agent: "build", model: { providerID, id: "unchanged-model" },
    error: { type: "rate_limit", message: "upstream error", status }, attempt: 2,
    decision: { retry: true, delay: 120_000 } } as RetryEvent;
}

test("WebSocket handshake replaces account headers at the pin; historical and non-Go sessions are unchanged", async () => {
  const f = await fixture();
  const wsEvent = (sessionID: string, providerID = "opencode-go"): HandshakeEvent => ({
    sessionID, kind: "primary", agent: "build", model: { providerID, id: "unchanged-model" },
    url: "wss://opencode.ai/inference/go/openai/v1/responses",
    headers: { authorization: "Bearer active-secondary", "x-opencode-org-id": "active-org", "x-other": "keep" },
  });
  const first = wsEvent("one");
  await f.handshake(first);
  assert.equal(first.headers.authorization, "Bearer access-d");
  assert.equal(first.headers["x-opencode-org-id"], "org-d");
  assert.equal(first.headers["x-other"], "keep");
  const second = wsEvent("two");
  await f.handshake(second);
  assert.equal(second.headers.authorization, "Bearer access-s");
  for (const e of [wsEvent("old"), wsEvent("three", "other-provider")]) {
    await f.handshake(e);
    assert.equal(e.headers.authorization, "Bearer active-secondary");
    assert.equal(e.headers["x-opencode-org-id"], "active-org");
  }
});

test("auxiliary-first, primary, continuation, title and compaction share one pin; native retries remain enabled", async () => {
  const f = await fixture();
  assert.deepEqual(f.hooks, ["http.request", "http.response", "experimental.ws.handshake"]);
  for (const kind of ["title", "primary", "primary", "compaction", "generate"] as const) {
    const e = event("one", kind);
    await f.call(e);
    assert.equal(e.request.headers.get("authorization"), "Bearer access-d");
    assert.equal(e.request.headers.get("x-opencode-org-id"), "org-d");
  }
  const second = event("two");
  await f.call(second);
  assert.equal(second.request.headers.get("authorization"), "Bearer access-s");
});

test("status reports durable pins without resolving credentials or allocating sessions", async () => {
  const f = await fixture();
  assert.deepEqual(f.outputSchema?.properties.availabilityPolicy, { type: "string", enum: ["known-cooldown-fail-closed"] });
  assert.ok(f.outputSchema?.required.includes("availabilityPolicy"));
  assert.deepEqual(await f.capabilities(), { availabilityPolicy: "known-cooldown-fail-closed" });
  assert.deepEqual(await f.pool(), { poolSize: 2 });
  const before = await f.status({ sessionID: "one" }) as StatusResult;
  assert.equal(f.resolves(), 0);
  assert.deepEqual(before, { cutoff: before.cutoff, nextConnection: "OpenCode Go", pinnedSessions: 0, connectionID: null, cooldowns: {} });
  await f.call(event("one"));
  const after = await f.status({ sessionID: "one" }) as StatusResult;
  assert.deepEqual(after, { cutoff: before.cutoff, nextConnection: "OpenCode Go 2", pinnedSessions: 1, connectionID: "d", cooldowns: {} });
  assert.deepEqual(await f.status({ sessionID: "unknown" }), {
    cutoff: before.cutoff, nextConnection: "OpenCode Go 2", pinnedSessions: 1, connectionID: null, cooldowns: {},
  });
  assert.equal(f.resolves(), 1);
  assert.doesNotMatch(JSON.stringify(after), /access-|org-|refresh/);
});

test("key connection removes stale account headers from HTTP and WebSocket requests", async () => {
  const f = await fixture(true);
  await f.call(event("oauth-first"));
  const e = event("key-second");
  for (const name of ["x-api-key", "api-key", "x-goog-api-key"]) e.request.headers.set(name, "stale-secret");
  await f.call(e);
  assert.equal(e.request.headers.get("authorization"), "Bearer saved-key");
  for (const name of ["x-api-key", "api-key", "x-goog-api-key", "x-opencode-org-id"]) assert.equal(e.request.headers.get(name), null);
  const ws: HandshakeEvent = { sessionID: "key-second", kind: "primary", agent: "build",
    model: { providerID: "opencode-go", id: "unchanged-model" },
    url: "wss://opencode.ai/inference/go/openai/v1/responses",
    headers: { Authorization: "old", "X-Api-Key": "old", "Api-Key": "old", "X-Goog-Api-Key": "old", "X-OpenCode-Org-Id": "old", "x-other": "keep" } };
  await f.handshake(ws);
  assert.deepEqual(ws.headers, { authorization: "Bearer saved-key", "x-other": "keep" });
});

test("routing preserves URL, body, model, cancellation, session affinity and non-account headers", async () => {
  const f = await fixture();
  const e = event("new");
  const request = e.request;
  const model = e.model;
  const body = request.body;
  const signal = request.signal;
  await f.call(e);
  assert.equal(e.request, request);
  assert.equal(e.request.body, body);
  assert.equal(e.request.signal, signal);
  assert.equal(e.model, model);
  assert.equal(e.request.url, "https://opencode.ai/inference/go/openai/v1/chat/completions?original=1");
  assert.equal(e.request.headers.get("x-opencode-session"), "original-affinity");
  assert.equal(e.request.headers.get("x-other"), "keep");
  assert.equal(await e.request.text(), "original body");
});

test("non-Go and historical-session requests retain their original account headers", async () => {
  const f = await fixture();
  for (const e of [event("new", "primary", "other-provider"), event("old")]) {
    const request = e.request;
    await f.call(e);
    assert.equal(e.request, request);
    assert.equal(e.request.headers.get("authorization"), "Bearer active-secondary");
    assert.equal(e.request.headers.get("x-opencode-org-id"), "active-org");
  }
});

test("a rate-limited session retains its caller and native retry decision", async () => {
  const f = await fixture();
  const first = event("one");
  await f.call(first);
  assert.equal(first.request.headers.get("authorization"), "Bearer access-d");
  await f.respond({ ...responseEvent("one", 429, "120"), request: first.request });

  const retry = event("one");
  await f.call(retry);
  assert.equal(retry.request.headers.get("authorization"), "Bearer access-d");
  assert.equal(retry.request.headers.get("x-opencode-org-id"), "org-d");
  assert.equal(await retry.request.text(), "original body");
  assert.equal((await f.status({ sessionID: "one" }) as StatusResult).connectionID, "d");

  const decision = retryEvent("one", 429);
  await f.retry(decision);
  assert.deepEqual(decision.decision, { retry: true, delay: 120_000 });
});

test("a managed 429 leaves the session pinned while new sessions skip the cooled account", async () => {
  const f = await fixture();
  const first = event("one");
  await f.call(first);
  // The managed 429 for the session pinned to OpenCode Go cools that account for 120s.
  await f.respond({ ...responseEvent("one", 429, "120"), request: first.request });
  const cooled = await f.status({ sessionID: "one" }) as StatusResult;
  assert.deepEqual(Object.keys(cooled.cooldowns), ["d"]);
  assert.ok(cooled.cooldowns["d"]! > Date.now());
  assert.equal(cooled.connectionID, "d");
  // Cursor pointed at OpenCode Go 2; the next session pins it, then skips cooled OpenCode Go.
  const second = event("two");
  await f.call(second);
  assert.equal(second.request.headers.get("authorization"), "Bearer access-s");
  const third = event("three");
  await f.call(third);
  assert.equal(third.request.headers.get("authorization"), "Bearer access-s");
  assert.equal(third.request.headers.get("x-opencode-org-id"), "org-s");
  const decision = retryEvent("one", 429);
  await f.retry(decision);
  assert.deepEqual(decision.decision, { retry: true, delay: 120_000 });
  const retry = event("one");
  await f.call(retry);
  assert.equal(retry.request.headers.get("authorization"), "Bearer access-d");
  assert.equal(retry.request.headers.get("x-opencode-org-id"), "org-d");
  assert.equal((await f.status({ sessionID: "one" }) as StatusResult).connectionID, "d");
});

test("only managed 429 responses are recorded and the response is never altered", async () => {
  const f = await fixture();
  const first = event("one");
  await f.call(first);
  // Other statuses, other providers and pin-less sessions record nothing.
  await f.respond(responseEvent("one", 500, "120"));
  await f.respond(responseEvent("one", 403, "120"));
  await f.respond(responseEvent("one", 429, "120", "other-provider"));
  await f.respond(responseEvent("old", 429, "120"));
  await f.respond(responseEvent("never-seen", 429, "120"));
  assert.deepEqual((await f.status({}) as StatusResult).cooldowns, {});
  // A managed 429 records the cooldown without consuming or replacing the response.
  const seen = responseEvent("one", 429, "120");
  Object.assign(seen, { request: first.request });
  const original = seen.response;
  await f.respond(seen);
  assert.equal(seen.response, original);
  assert.equal(seen.response.status, 429);
  assert.equal(seen.response.headers.get("retry-after"), "120");
  assert.equal(await seen.response.text(), "upstream-body");
  const cooled = await f.status({}) as StatusResult;
  assert.deepEqual(Object.keys(cooled.cooldowns), ["d"]);
  assert.ok(cooled.cooldowns["d"]! > Date.now());
  assert.doesNotMatch(JSON.stringify(cooled), /access-|org-|refresh/);
});

test("delayed concurrent 429s cool their actual request accounts while both session pins remain unchanged", async () => {
  const f = await fixture();
  const first = event("one");
  const delayed = event("two", "title");
  await Promise.all([f.call(first), f.call(delayed)]);
  await f.respond({ ...responseEvent("one", 429, "120"), request: first.request });
  const retries = [event("one"), event("one", "compaction")];
  await Promise.all(retries.map(e => f.call(e)));
  for (const e of retries) {
    assert.equal(e.request.headers.get("authorization"), "Bearer access-d");
    assert.equal(e.request.headers.get("x-opencode-org-id"), "org-d");
  }
  await f.respond({ ...responseEvent("two", 429, "300"), request: delayed.request });
  const after = await f.status({ sessionID: "one" }) as StatusResult;
  assert.equal(after.connectionID, "d");
  assert.equal((await f.status({ sessionID: "two" }) as StatusResult).connectionID, "s");
  assert.deepEqual(Object.keys(after.cooldowns).sort(), ["d", "s"]);
  assert.ok(after.cooldowns.s! > after.cooldowns.d!);
  await f.respond({ ...responseEvent("one", 429, "400"), request: retries[0]!.request });
  const decision = retryEvent("one", 429);
  await f.retry(decision);
  assert.deepEqual(decision.decision, { retry: true, delay: 120_000 });
  const bothCooled = event("one");
  await f.call(bothCooled);
  assert.equal(bothCooled.request.headers.get("authorization"), "Bearer access-d");
});

test("native auth, network, non-Go and unmanaged retry decisions remain unchanged", async () => {
  const f = await fixture();
  await f.call(event("one"));
  for (const e of [retryEvent("one", 401), retryEvent("one", 429), retryEvent("one", 500),
    retryEvent("one", 429, "other-provider"), retryEvent("old", 429), retryEvent("unknown", 429)]) {
    e.decision = { retry: false };
    await f.retry(e);
    assert.deepEqual(e.decision, { retry: false });
  }
});
