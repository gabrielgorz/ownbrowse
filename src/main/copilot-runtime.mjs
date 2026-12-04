import { join } from "node:path";
import { pathToFileURL } from "node:url";
import protocol from "./codeprotocol.js";

const app = process.versions.electron ? (await import("electron")).app : null;
const { target } = protocol;
const sdk = app
  ? pathToFileURL(join(app.getAppPath(), "src/main/copilot-sdk.mjs")).href
  : new URL("./copilot-sdk.mjs", import.meta.url);
export const { CopilotClient, RuntimeConnection } = await import(sdk);
// The wrapper is a path anchor for FFI. The SDK loads its sibling runtime.node.
export const runtimePath = app?.isPackaged ? join(process.resourcesPath, "app.asar.unpacked", "node_modules",
  "@microsoft", `copilot-sdk-${target}`, "prebuilds", target, process.platform === "win32" ? "copilot-runtime.exe" : "copilot-runtime") : undefined;
