const { link, mkdtemp, rm, writeFile } = require("node:fs/promises");
const path = require("node:path");

// Publish only a complete verified download, without replacing an existing installer.
async function saveVerified(directory, name, bytes) {
  if (!path.isAbsolute(directory) || !name || name !== path.basename(name)) {
    throw new Error("Invalid installer destination");
  }
  const staging = await mkdtemp(path.join(directory, ".download-"));
  try {
    const file = path.join(staging, "verified");
    await writeFile(file, bytes, { flag: "wx", mode: 0o600, flush: true });
    await link(file, path.join(directory, name));
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

module.exports = { saveVerified };
