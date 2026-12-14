const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { randomUUID } = require("node:crypto");

const GEMINI_PAGE_ARGS = [
  "--prompt", "", "--skip-trust", "--approval-mode", "default", "--extensions", "none",
  "--admin-policy", "../deny.toml", "--output-format", "json"
];

async function geminiPageEnvironment(root, env) {
  if (env.GEMINI_FORCE_ENCRYPTED_FILE_STORAGE === "true") return null;
  const home = env.GEMINI_CLI_HOME || env.HOME || os.homedir();
  if (!path.isAbsolute(home)) return null;
  const originalProfile = path.join(home, ".gemini");
  try {
    const settings = JSON.parse(await fs.readFile(path.join(originalProfile, "settings.json"), "utf8"));
    if (settings?.security?.auth?.selectedType !== "oauth-personal") return null;
  } catch { return null; }
  const oauth = path.join(originalProfile, "oauth_creds.json");
  const cwd = path.join(root, "workspace");
  const profile = path.join(root, ".gemini");
  const tmp = path.join(root, "tmp");
  await Promise.all([profile, cwd, tmp].map(dir => fs.mkdir(dir, { recursive: true, mode: 0o700 })));
  await Promise.all([
    fs.writeFile(path.join(root, "deny.toml"), '[[rule]]\ntoolName = "*"\ndecision = "deny"\npriority = 999\n', { mode: 0o600 }),
    // Stop dotenv discovery at the empty workspace before it reaches ancestors.
    fs.writeFile(path.join(cwd, ".env"), "", { mode: 0o600 }),
    fs.writeFile(path.join(profile, "settings.json"), JSON.stringify({
      security: { auth: { selectedType: "oauth-personal", enforcedType: "oauth-personal" }, allowedExtensions: ["(?!)"] },
      tools: { core: [], discoveryCommand: "", callCommand: "", useRipgrep: false },
      hooksConfig: { enabled: false },
      experimental: { enableAgents: false, gemmaModelRouter: { enabled: false } },
      context: { fileName: "OWNBROWSE-no-context.md", includeDirectoryTree: false },
      mcp: { serverCommand: "", allowed: ["ownbrowse-no-server-" + randomUUID()] },
      telemetry: { enabled: false },
      privacy: { usageStatisticsEnabled: false }
    }), { mode: 0o600 })
  ]);
  // v0.73.0's OAuth reader accepts the CLI's existing credential JSON at this
  // path. Any refresh and session recording go to the disposable Gemini home.
  return { cwd, env: {
    PATH: env.PATH, HOME: root, GEMINI_CLI_HOME: root, TMPDIR: tmp,
    NO_BROWSER: "true", GOOGLE_APPLICATION_CREDENTIALS: oauth
  } };
}

module.exports = { GEMINI_PAGE_ARGS, geminiPageEnvironment };
