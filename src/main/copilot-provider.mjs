import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CopilotClient, RuntimeConnection } from "@microsoft/copilot-sdk";


export async function copilotProposal(token, request, runtimePath, Client = CopilotClient) {
  const root = mkdtempSync(join(tmpdir(), "ownbrowse-copilot-"));
  let client;
  try {
    client = new Client({
      mode: "empty",
      runtime: RuntimeConnection.forInProcess({ baseDirectory: root }),
      github: { token, useLoggedInUser: false },
      observability: { logLevel: "none" },
    });
    // SDK 2.0.7 reads this snapshot at FFI startup. Do not inherit endpoint,
    // credential, configuration or telemetry overrides from process.env.
    client.resolvedEnv = runtimePath ? { COPILOT_CLI_PATH: runtimePath } : {};
    await client.start();
    if (!(await client.getAuthStatus()).isAuthenticated) return { unavailable: true };
    const session = await client.createSession({
      model: "gpt-4.1",
      workingDirectory: root,
      enableConfigDiscovery: false,
      github: { capi: { enabled: true }, telemetryEnabled: false },
      inference: { providers: [], models: [] },
      tools: { availableTools: [], definitions: [] },
      permissions: { onRequest: () => ({ kind: "denied-interactively-by-user" }) },
      agents: { includedBuiltinAgents: [] },
      skills: { enabled: false },
      mcp: { servers: {} },
      hooks: { enableRepositoryHooks: false },
      state: { infiniteSessions: { enabled: false }, memory: { enabled: false }, enableCrossSessionStore: false, skipEmbeddingRetrieval: true },
      systemMessage: { mode: "replace", content:
        'Return only JSON {"file":"…","edit":{…}} for one Ownbrowse customization. ' +
        'style.css accepts #RRGGBB for --accent, --background, --text, --palette-surface and --page-bg. ' +
        'settings.json accepts theme (dark/light/system), tab_layout (arc/top), favorites_view (icons/list), show_logo (boolean). ' +
        'keys.json accepts shortcut strings mapped to Ownbrowse action IDs. Never return commands or file contents. Return {} if unsupported.' },
    });
    try {
      await session.rpc.tools.initializeAndValidate();
      if ((await session.rpc.tools.getCurrentMetadata()).tools.length !== 0) throw new Error();
      const result = await session.sendAndWait({ prompt: request }, 30000);
      if (!result) return { unavailable: true };
      const raw = result.data.content;
      return raw.includes(token) ? null : raw;
    } finally {
      await client.deleteSession(session.sessionId);
    }
  } catch {
    return { unavailable: true };
  } finally {
    try { await client?.stop(); } finally { rmSync(root, { recursive: true, force: true }); }
  }
}
