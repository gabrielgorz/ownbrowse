import { CopilotClient, RuntimeConnection, runtimePath } from "./copilot-runtime.mjs";
import { homedir } from "node:os";

const empty = value => Array.isArray(value) && value.length === 0;
const unmanaged = policy => policy?.source === "none" && policy.failClosed === false &&
  policy.deviceManaged === false && policy.serverManaged === false && policy.clientManaged === false &&
  policy.policyHelperManaged === false && policy.policyHelperFailure === undefined &&
  policy.settings === undefined && empty(policy.managedKeys);

export async function pageCopilot(context, instructions, cwd, signal, env, Client = CopilotClient) {
  const loginPaths = Object.fromEntries(
    ["COPILOT_HOME", "HOME", "USERPROFILE", "XDG_CONFIG_HOME", "XDG_DATA_HOME",
      "XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS"].filter(name => env[name]).map(name => [name, env[name]]));
  const client = new Client({
    mode: "coding-agent",
    runtime: RuntimeConnection.forInProcess(),
    github: { useLoggedInUser: true },
    observability: { logLevel: "none" },
  });
  client.resolvedEnv = {
    ...(runtimePath ? { COPILOT_CLI_PATH: runtimePath } : {}),
    ...loginPaths,
  };
  const cleanHooks = async () => {
    signal.throwIfAborted();
    const found = await client.rpc.hooks.discover({ excludeHostHooks: true, projectPaths: [cwd] });
    return empty(found?.hooks) && empty(found?.warnings) && empty(found?.errors);
  };
  let session, cancellation;
  // Force shutdown also disposes the transport of a pending startup or policy RPC.
  const abort = () => {
    cancellation = client.forceStop();
    void cancellation.catch(() => {}); // The pending SDK call may settle after shutdown rejects.
  };
  signal.throwIfAborted();
  signal.addEventListener("abort", abort, { once: true });
  try {
    await client.start();
    signal.throwIfAborted();
    if ((await client.getAuthStatus())?.isAuthenticated !== true) return;
    signal.throwIfAborted();
    // The pinned SDK exposes the startup verdict through its internal RPC only.
    const startup = await client.internalRpc.managedSettings.resolveStartupPolicy({
      retainAndApply: false, bypassCacheRead: true, policyHelperEnabled: true,
      userAgent: "Ownbrowse", platform: process.platform, homeDirectory: homedir(),
      environment: loginPaths,
    });
    signal.throwIfAborted();
    if (startup?.serverResolution !== "live" || startup.serverFetchFailed !== false ||
        startup.deviceLoadFailed !== false || startup.policyHelperLoadFailed !== false ||
        startup.policyUndetermined !== false || startup.permissionPolicyUndetermined !== false ||
        startup.managedPolicyPresent !== false || startup.forceLoginOrgs?.allowed !== true ||
        startup.forceLoginOrgs.enforced !== false || !empty(startup.forceLoginOrgs.policyDiagnostics) ||
        !empty(startup.warnings)) return;
    // A signed-out startup resolution can also report "live". Require an account-bound result.
    const policy = await client.rpc.managedSettings.resolve({});
    if (typeof policy?.account !== "string" || !policy.account || !unmanaged(policy.resolved) ||
        !empty(policy.diagnostics) || !Array.isArray(policy.layers) || policy.layers.length !== 2 ||
        policy.layers[0]?.source !== "device" || policy.layers[1]?.source !== "server" ||
        policy.layers.some(layer => layer.settings !== undefined) || !await cleanHooks()) return;
    signal.throwIfAborted();
    session = await client.createSession({
      workingDirectory: cwd,
      enableConfigDiscovery: false,
      github: { capi: { enabled: true }, fetchManagedSettings: true, telemetryEnabled: false },
      inference: { providers: [], models: [] },
      tools: { availableTools: [], definitions: [] },
      permissions: { onRequest: () => ({ kind: "denied-interactively-by-user" }) },
      agents: { includedBuiltinAgents: [] },
      skills: { enabled: false },
      instructions: { onDemandDiscovery: false },
      git: { enableHostGitOperations: false },
      extensions: { enabled: false },
      extensionSources: { user: false, project: false, plugins: false, session: false },
      mcp: { servers: {}, enableApps: false },
      hooks: { enableHostHooks: false, enableRepositoryHooks: false },
      state: { infiniteSessions: { enabled: false }, memory: { enabled: false }, enableCrossSessionStore: false, skipEmbeddingRetrieval: true },
      systemMessage: { mode: "replace", content: instructions },
    });
    signal.throwIfAborted();
    const managed = session.rpc.managedSettings;
    if (!unmanaged(await managed.refresh()) || !unmanaged(await managed.getCurrentSnapshot()) ||
        !empty((await session.rpc.mcp.listConfigured())?.servers)) return;
    await session.rpc.tools.initializeAndValidate();
    if (!empty((await session.rpc.tools.getCurrentMetadata())?.tools) || !await cleanHooks()) return;
    signal.throwIfAborted();
    const result = await session.sendAndWait({ prompt: context }, 30000);
    signal.throwIfAborted();
    const raw = result?.data?.content;
    if (typeof raw === "string" && raw.length <= 64 * 1024) return JSON.parse(raw);
  } finally {
    try {
      if (!cancellation) {
        try {
          if (session) await client.deleteSession(session.sessionId);
        } finally {
          if (!cancellation) await client.stop();
        }
      }
    } finally {
      signal.removeEventListener("abort", abort);
      await cancellation;
      signal.throwIfAborted();
    }
  }
}
