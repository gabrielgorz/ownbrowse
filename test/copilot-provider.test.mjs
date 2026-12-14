import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import { test } from "node:test";
import { CopilotClient } from "@microsoft/copilot-sdk";
import { copilotProposal } from "../src/main/copilot-provider.mjs";

test("Copilot FFI wiring uses only the explicit PAT, denies tools and returns text", async () => {
  const token = "github_pat_synthetic_explicit_only";
  const initialEnv = process.env.COPILOT_SDK_AUTH_TOKEN;
  const raw = '{"file":"style.css","edit":{"--accent":"#123456"}}';
  let root, deleted = false, stopped = false, sent = false, failAuth = false, hasTools = false, echoToken = false;
  class OfflineClient extends CopilotClient {
    async start() {
      assert.equal(this.connectionConfig.kind, "inprocess");
      assert.equal(this.options.useLoggedInUser, false);
      assert.equal(this.options.logLevel, "none");
      const env = this.buildRuntimeEnv();
      assert.equal(env.COPILOT_SDK_AUTH_TOKEN, token);
      assert.equal(env.GH_TOKEN, undefined);
      assert.equal(env.COPILOT_API_URL, undefined);
      assert.equal(process.env.COPILOT_SDK_AUTH_TOKEN, initialEnv);
      root = env.COPILOT_HOME;
    }
    async getAuthStatus() { return { isAuthenticated: !failAuth }; }
    async createSession(config) {
      assert.equal(config.github.capi.enabled, true);
      assert(!JSON.stringify(config).includes(token));
      assert.deepEqual(config.inference.providers, []);
      assert.deepEqual(config.tools, { availableTools: [], definitions: [] });
      assert.equal(config.permissions.onRequest().kind, "denied-interactively-by-user");
      return {
        sessionId: "fixture",
        rpc: { tools: { async initializeAndValidate() {}, async getCurrentMetadata() { return { tools: hasTools ? [{ name: "unexpected" }] : [] }; } } },
        async sendAndWait({ prompt }) {
          assert.equal(prompt, "change accent");
          assert.deepEqual(readdirSync(root), []);
          sent = true;
          return { data: { content: echoToken ? token : raw } };
        },
      };
    }
    async deleteSession(id) { assert.equal(id, "fixture"); deleted = true; }
    async stop() { stopped = true; }
  }
  assert.equal(await copilotProposal(token, "change accent", undefined, OfflineClient), raw);
  assert(sent && deleted && stopped);
  assert.equal(existsSync(root), false);
  failAuth = true;
  sent = false;
  assert.deepEqual(await copilotProposal(token, "change accent", undefined, OfflineClient), { unavailable: true });
  assert.equal(sent, false);
  assert.equal(existsSync(root), false);
  failAuth = false;
  hasTools = true;
  assert.deepEqual(await copilotProposal(token, "change accent", undefined, OfflineClient), { unavailable: true });
  assert.equal(sent, false);
  hasTools = false;
  echoToken = true;
  assert.equal(await copilotProposal(token, "change accent", undefined, OfflineClient), null);
});

test("Page Copilot sends context only after authenticated policy, hooks, MCP and tool checks", async () => {
  const { pageCopilot } = await import("../src/main/pagecopilot.mjs");
  const policy = { source: "none", managedKeys: [], failClosed: false, deviceManaged: false,
    serverManaged: false, clientManaged: false, policyHelperManaged: false };
  const startup = { serverResolution: "live", serverFetchFailed: false, deviceLoadFailed: false,
    policyHelperLoadFailed: false, policyUndetermined: false, permissionPolicyUndetermined: false,
    managedPolicyPresent: false, warnings: [], forceLoginOrgs: { allowed: true, enforced: false, policyDiagnostics: [] } };
  for (const fail of ["auth", "startup", "account", "hook", "hook-error", "refresh", "snapshot", "mcp", "tools", "cancel", "cancel-sending", ""]) {
    const signal = new AbortController();
    const events = [];
    let hookChecks = 0;
    class OfflineClient {
      constructor(options) {
        assert.deepEqual(options.github, { useLoggedInUser: true });
        assert.equal(options.mode, "coding-agent");
      }
      async start() { assert.deepEqual(this.resolvedEnv, { COPILOT_HOME: "/synthetic/login" }); }
      async getAuthStatus() { return { isAuthenticated: fail !== "auth" }; }
      internalRpc = { managedSettings: { resolveStartupPolicy: async request => {
        assert.equal(request.retainAndApply, false);
        assert.equal(request.bypassCacheRead, true);
        return fail === "startup" ? { ...startup, managedPolicyPresent: true } : startup;
      } } };
      rpc = {
        managedSettings: { resolve: async () => ({
          account: fail === "account" ? undefined : "opaque-fixture", resolved: policy, diagnostics: [],
          layers: [{ source: "device" }, { source: "server" }],
        }) },
        hooks: { discover: async ({ excludeHostHooks }) => {
          assert.equal(excludeHostHooks, true);
          if (++hookChecks === 2 && fail === "cancel") signal.abort();
          return { hooks: fail === "hook" ? [{ origin: "policy" }] : [], warnings: [],
            errors: hookChecks === 2 && fail === "hook-error" ? ["incomplete"] : [] };
        } },
      };
      async createSession(options) {
        events.push("create");
        assert.equal(options.model, undefined);
        assert.equal(options.enableConfigDiscovery, false);
        assert.deepEqual(options.hooks, { enableHostHooks: false, enableRepositoryHooks: false });
        assert.deepEqual(options.tools.availableTools, []);
        assert.equal(options.systemMessage.content, "Fixed instructions");
        assert(!JSON.stringify(options).includes("Synthetic page context"));
        return { sessionId: "fixture", rpc: {
          managedSettings: { refresh: async () => fail === "refresh" ? undefined : policy,
            getCurrentSnapshot: async () => fail === "snapshot" ? { ...policy, source: "server" } : policy },
          mcp: { listConfigured: async () => ({ servers: fail === "mcp" ? [{}] : [] }) },
          tools: { async initializeAndValidate() {}, getCurrentMetadata: async () => ({ tools: fail === "tools" ? [{}] : [] }) },
        }, async sendAndWait({ prompt }) {
          assert.equal(hookChecks, 2);
          assert.equal(prompt, "Synthetic page context");
          events.push("send");
          if (fail === "cancel-sending") signal.abort();
          return { data: { content: '{"answer":"Fixture","linkId":0}' } };
        } };
      }
      async deleteSession() { events.push("delete"); }
      async stop() { events.push("stop"); }
      async forceStop() { events.push("forceStop"); }
    }
    const run = pageCopilot("Synthetic page context", "Fixed instructions", "/synthetic/work", signal.signal,
      { COPILOT_HOME: "/synthetic/login", GH_TOKEN: "ignored", GITHUB_TOKEN: "ignored" }, OfflineClient);
    if (fail.startsWith("cancel")) await assert.rejects(run, { name: "AbortError" });
    else assert.deepEqual(await run, fail ? undefined : { answer: "Fixture", linkId: 0 });
    const created = !["auth", "startup", "account", "hook"].includes(fail);
    const lifecycle = fail.startsWith("cancel")
      ? ["create", ...(fail === "cancel-sending" ? ["send"] : []), "forceStop"]
      : [...(created ? ["create", ...(fail ? [] : ["send"]), "delete"] : []), "stop"];
    assert.deepEqual(events, lifecycle, fail);
  }
});

test("Page Copilot force-stops a pending startup or preflight before it can progress", { timeout: 5000 }, async () => {
  const { pageCopilot } = await import("../src/main/pagecopilot.mjs");
  const stages = ["start", "auth", "policy"];
  for (const stage of stages) {
    const controller = new AbortController();
    const entered = Promise.withResolvers(), pending = Promise.withResolvers(), shutdown = Promise.withResolvers();
    const events = [];
    const phase = async (name, result) => {
      events.push(name);
      if (name === stage) {
        entered.resolve();
        await pending.promise;
      }
      return result;
    };
    class OfflineClient {
      start() { return phase("start"); }
      getAuthStatus() { return phase("auth", { isAuthenticated: true }); }
      internalRpc = { managedSettings: { resolveStartupPolicy: () => phase("policy") } };
      async forceStop() {
        events.push("forceStop");
        await shutdown.promise;
        events.push("disposed");
      }
      async stop() { events.push("stop"); }
    }
    const run = pageCopilot("Synthetic page context", "Fixed instructions", "/synthetic/work",
      controller.signal, {}, OfflineClient);
    let finished = false;
    const rejected = assert.rejects(run, { name: "AbortError" }).then(() => { finished = true; });
    await entered.promise;
    controller.abort();
    const prefix = stages.slice(0, stages.indexOf(stage) + 1);
    assert.deepEqual(events, [...prefix, "forceStop"]);
    // Simulate a late SDK result while transport shutdown is still in progress.
    pending.resolve();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(finished, false);
    assert.deepEqual(events, [...prefix, "forceStop"]);
    shutdown.resolve();
    await rejected;
    assert.deepEqual(events, [...prefix, "forceStop", "disposed"]);
  }
});
