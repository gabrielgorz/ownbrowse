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
