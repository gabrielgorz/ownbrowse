// Run in Electron's main process with a fresh HOME and no inherited credentials.
import assert from "node:assert/strict";
import { join } from "node:path";
import { mkdtempSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { app } from "electron";
import { CopilotClient, RuntimeConnection, runtimePath } from "./copilot-runtime.mjs";

const root = mkdtempSync(join(tmpdir(), "ownbrowse-copilot-probe-"));
app.setPath("userData", root);
const client = new CopilotClient({
  mode: "empty",
  runtime: RuntimeConnection.forInProcess({ baseDirectory: join(root, "runtime") }),
  github: { useLoggedInUser: false },
});

client.resolvedEnv = runtimePath ? { COPILOT_CLI_PATH: runtimePath } : {};

async function checkTools(availableTools, definitions, expected) {
  const session = await client.createSession({
    workingDirectory: root,
    enableConfigDiscovery: false,
    tools: { availableTools, definitions },
    permissions: { onRequest: () => ({ kind: "denied-interactively-by-user" }) },
    agents: { includedBuiltinAgents: [] },
    skills: { enabled: false },
    mcp: { servers: {} },
    hooks: { enableRepositoryHooks: false },
    state: { infiniteSessions: { enabled: false }, enableCrossSessionStore: false },
  });
  try {
    await session.rpc.tools.initializeAndValidate();
    const { tools } = await session.rpc.tools.getCurrentMetadata();
    assert.deepEqual(tools.map(tool => tool.name), expected);
  } finally {
    await client.deleteSession(session.sessionId);
  }
}

let status = 1;
try {
  await client.start();
  assert.equal((await client.getAuthStatus()).isAuthenticated, false);
  await checkTools([], [], []);
  await checkTools(["probe_marker"], [{
    name: "probe_marker", description: "Synthetic metadata control",
    handler: () => assert.fail("The probe must not execute tools"),
  }], ["probe_marker"]);
  status = 0;
} catch (error) {
  console.error(error);
} finally {
  try {
    const errors = await client.stop();
    if (errors.length) throw new AggregateError(errors, "Copilot probe shutdown failed");
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}
if (status === 0) console.log(`Copilot FFI and tool metadata verified on Electron ${process.versions.electron} (${process.platform}/${process.arch}); no model call${globalThis.ownbrowseBoot ? `; overlay ${globalThis.ownbrowseBoot.version}` : ""}`);
app.exit(status);
