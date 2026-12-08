const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { selectUpdate, verifyCandidate } = require("./rules.cjs");

const zip = Buffer.from("504b0506000000000000000000000000000000000000", "hex"); // Empty ZIP.
const exe = Buffer.alloc(544); // Synthetic x86 NSIS stub for an x64 payload.
exe.write("MZ");
exe.writeUInt32LE(64, 60);
exe.write("PE\0\0", 64);
exe.writeUInt16LE(0x014c, 68);
exe.writeUInt16LE(1, 70);
exe.writeUInt16LE(224, 84);
exe.writeUInt16LE(0x10b, 88);
exe.writeUInt32LE(160, 312 + 16);
exe.writeUInt32LE(352, 312 + 20);
exe.writeUInt32LE(0xdeadbeef, 516);
exe.write("NullsoftInst", 520);
exe.writeUInt32LE(1, 532);
exe.writeUInt32LE(32, 536);

function fixture(platform = "darwin", arch = "arm64", type = "zip", bytes = zip) {
  const target = { platform, arch };
  const slug = { darwin: "macos", win32: "windows", linux: "linux" }[platform];
  const file = `ownbrowse-rust-cef-experiment-${slug}-${arch}.${type}`;
  const manifest = {
    version: "1.10.0", platform, arch, type, file, size: bytes.length,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  };
  const release = {
    tag_name: "experimental-rust-cef-1.10.0", draft: false, prerelease: false,
    assets: [{ name: file, size: bytes.length }],
  };
  return { release, manifest, target, current: "1.9.99", bytes };
}

test("selects and verifies only a newer full package for the exact target", () => {
  for (const input of [fixture(), fixture("win32", "x64", "exe", exe)]) {
    assert.deepEqual(selectUpdate(input), input.manifest);
    assert.equal(verifyCandidate(input), true);
    for (const current of ["1.10.0", "1.11.0", "2.0.0", "1.09.99", " 1.9.99", "1.9.99\n", "1.9.99-beta"]) {
      assert.equal(selectUpdate({ ...input, current }), null);
    }
  }
});

test("fails closed for other releases, targets, types and ambiguous assets", () => {
  const input = fixture();
  for (const tag_name of ["v1.10.0", "experimental-rust-cef-1.10.1", "experimental-rust-cef-1.10.0-beta"]) {
    assert.equal(selectUpdate({ ...input, release: { ...input.release, tag_name } }), null);
  }
  for (const patch of [{ draft: true }, { prerelease: true }, { assets: [] },
    { assets: [...input.release.assets, ...input.release.assets] },
    { assets: [{ ...input.release.assets[0], size: 1 }] }]) {
    assert.equal(selectUpdate({ ...input, release: { ...input.release, ...patch } }), null);
  }
  for (const target of [{ platform: "darwin", arch: "x64" }, { platform: "win32", arch: "arm64" },
    { platform: "linux", arch: "x64" }]) {
    assert.equal(selectUpdate({ ...input, target }), null);
  }
  for (const patch of [{ size: 0 }, { size: "22" }, { size: Number.MAX_SAFE_INTEGER + 1 },
    { sha256: "a".repeat(64) + "\n" }, { type: "exe" }, { type: "tar.gz" },
    { file: "../" + input.manifest.file }, { arch: "x64" }, { electron: "39" }]) {
    assert.equal(selectUpdate({ ...input, manifest: { ...input.manifest, ...patch } }), null);
  }
  assert.equal(selectUpdate(fixture("darwin", "x64")), null);
});

test("rejects truncated, altered and mislabeled bytes even with a matching manifest for the wrong format", () => {
  const input = fixture();
  const altered = Buffer.from(zip);
  altered[10] ^= 1;
  for (const bytes of [altered, zip.subarray(0, -1), zip.toString("hex")]) {
    assert.equal(verifyCandidate({ ...input, bytes }), false);
  }
  assert.equal(verifyCandidate(fixture("win32", "x64", "exe", zip)), false);
  const plainPe = Buffer.from(exe);
  plainPe.fill(0, 512);
  assert.equal(verifyCandidate(fixture("win32", "x64", "exe", plainPe)), false);
  const wrongMachine = Buffer.from(exe);
  wrongMachine.writeUInt16LE(0xaa64, 68);
  assert.equal(verifyCandidate(fixture("win32", "x64", "exe", wrongMachine)), false);
});

test("recognizes the other packaged formats only for their allowed targets", () => {
  const dmg = Buffer.alloc(512);
  dmg.write("koly");
  const deb = Buffer.from("!<arch>\ndebian-binary ");
  const appImage = Buffer.alloc(64);
  appImage.writeUInt32BE(0x7f454c46);
  appImage[4] = 2;
  appImage[5] = 1;
  appImage.write("AI\x02", 8);
  appImage.writeUInt16LE(62, 18);
  for (const [platform, arch, type, bytes] of [
    ["darwin", "arm64", "dmg", dmg], ["linux", "x64", "deb", deb],
    ["linux", "x64", "AppImage", appImage],
  ]) {
    assert.equal(verifyCandidate(fixture(platform, arch, type, bytes)), true);
    assert.equal(verifyCandidate(fixture(platform, arch, type, zip)), false);
  }
  assert.equal(selectUpdate(null), null);
  assert.equal(verifyCandidate(null), false);
});
