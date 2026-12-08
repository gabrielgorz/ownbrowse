// Run only against caller-controlled private staging, never a live plugin folder.
const fs = require("node:fs");
const path = require("node:path");
const { reviewLocal } = require("./review.cjs");
const { hashFile } = require("../../../src/main/plugins.js");

function exportLocal(folder) {
  const review = reviewLocal(folder);
  const files = review.files.map(({ rel, sha256 }) => {
    const file = path.join(folder, rel);
    if (fs.realpathSync(file) !== file) throw new Error("Plugin path changed");
    const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    try {
      const stat = fs.fstatSync(fd);
      if (!stat.isFile() || stat.nlink !== 1 || stat.size > review.bytes) throw new Error("Plugin file changed");
      const bytes = Buffer.alloc(stat.size);
      let offset = 0;
      while (offset < bytes.length) {
        const n = fs.readSync(fd, bytes, offset, bytes.length - offset, null);
        if (!n) throw new Error("Plugin file changed");
        offset += n;
      }
      if (fs.readSync(fd, Buffer.alloc(1), 0, 1, null) || hashFile(bytes) !== sha256)
        throw new Error("Plugin file changed");
      return { rel, hex: bytes.toString("hex") };
    } finally { fs.closeSync(fd); }
  });
  return { review, files };
}

if (require.main === module) {
  try { process.stdout.write(JSON.stringify(exportLocal(process.argv[2]))); }
  catch (error) { process.stderr.write(error.message + "\n"); process.exitCode = 1; }
}
module.exports = { exportLocal };
