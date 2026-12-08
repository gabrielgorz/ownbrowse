const ui = require("./cef-ui-pack.cjs");
const { isNewer, selectUpdate, verifyCandidate } = require("./rules.cjs");
const { packagesFor, maxPackageBytes } = require("./packages.cjs");

const { stableDownloads } = require("../../../site/downloads.js");

const repo = "gabrielgorz/ownbrowse";
const releasesUrl = `https://api.github.com/repos/${repo}/releases?per_page=30`;
const latestUrl = `https://api.github.com/repos/${repo}/releases/latest`;
const cdn = new Set(["release-assets.githubusercontent.com", "objects.githubusercontent.com"]);

function assetUrl(tag, file) {
  return `https://github.com/${repo}/releases/download/${tag}/${file}`;
}

async function read(fetcher, address, limit, expected, allowCdn = false, timeout = 15_000) {
  let url = new URL(address);
  const options = { redirect: "manual", signal: AbortSignal.timeout(timeout) };
  let response = await fetcher(url, options);
  if (allowCdn && [301, 302, 303, 307, 308].includes(response.status)) {
    await response.body?.cancel();
    url = new URL(response.headers.get("location"));
    if (url.protocol !== "https:" || !cdn.has(url.hostname) || url.port || url.username || url.password) {
      throw new Error("Invalid update redirect");
    }
    response = await fetcher(url, options);
  }

  const length = response.headers.get("content-length");
  if (response.status !== 200 || !response.body || (length !== null &&
      (!/^\d+$/.test(length) || Number(length) > limit || (expected && Number(length) !== expected)))) {
    await response.body?.cancel();
    throw new Error("Invalid update response");
  }
  const bytes = expected ? Buffer.allocUnsafe(expected) : null;
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    if (chunk.length > limit - size) throw new Error("Update exceeds size limit");
    if (bytes) bytes.set(chunk, size);
    else chunks.push(Buffer.from(chunk));
    size += chunk.length;
  }
  if (expected && size !== expected) throw new Error("Incomplete update");
  return bytes ?? Buffer.concat(chunks, size);
}

function createUpdateSource(fetcher = fetch, channel = "experimental") {
  if (!["experimental","stable"].includes(channel)) throw Error("Unknown update channel");
  const stable = channel === "stable";
  const tagPrefix = stable ? "v" : "experimental-rust-cef-";
  const checked = new WeakMap();

  async function checkUpdate({ target, current, host }) {
    const matches = pkg => pkg.platform === target?.platform && pkg.arch === target?.arch &&
      (!stable || pkg.platform !== "linux" || pkg.type === (target.portable ? "AppImage" : "deb"));
    if (!packagesFor("0.0.0", channel).some(matches)) return null;
    const metadata = JSON.parse(await read(fetcher, stable ? latestUrl : releasesUrl, 2 * 1024 * 1024));
    if (stable && !stableDownloads(metadata)) return null;
    const releases = stable ? [metadata] : metadata;
    if (!Array.isArray(releases)) throw new Error("Invalid release list");
    let chosen, version, pkg;
    for (const release of releases) {
      if (release?.draft !== false || release.prerelease !== false ||
          typeof release.tag_name !== "string" || !release.tag_name.startsWith(tagPrefix) ||
          !Array.isArray(release.assets)) continue;
      const candidateVersion = release.tag_name.slice(tagPrefix.length);
      if (!isNewer(candidateVersion, version ?? current)) continue;
      const candidatePackage = packagesFor(candidateVersion, channel).filter(matches).find(({ file, manifestFile }) =>
        release.assets.some(asset => asset?.name === file) &&
        release.assets.some(asset => asset?.name === manifestFile));
      if (candidatePackage) [chosen, version, pkg] = [release, candidateVersion, candidatePackage];
    }
    if (!chosen) return null;
    const manifests = chosen.assets.filter(asset => asset?.name === pkg.manifestFile);
    if (manifests.length !== 1 || !Number.isSafeInteger(manifests[0].size) ||
        manifests[0].size <= 0 || manifests[0].size > 4096) throw new Error("Invalid manifest asset");
    const manifest = JSON.parse(await read(fetcher, assetUrl(chosen.tag_name, pkg.manifestFile),
      manifests[0].size, manifests[0].size, true));
    const input = { channel, release: chosen, manifest, target: { ...target }, current };
    const candidate = selectUpdate(input);
    if (!candidate || candidate.type !== pkg.type || candidate.size > maxPackageBytes) {
      throw new Error("Invalid update manifest");
    }
    if (stable && host) {
      const versioned = ui.packFile(version);
      const sizes = [ui.manifestFile, versioned, "SHA256SUMS.txt"].map(name => {
        const entries = chosen.assets.filter(asset => asset?.name === name);
        return entries.length === 1 ? entries[0].size : 0;
      });
      if (sizes.every((size, i) => Number.isSafeInteger(size) && size > 0 && size <= [4096,ui.limit,65536][i])) {
        try {
          const raw = await read(fetcher,assetUrl(chosen.tag_name,ui.manifestFile),sizes[0],sizes[0],true);
          const manifest = JSON.parse(raw);
          const sums = (await read(fetcher,assetUrl(chosen.tag_name,"SHA256SUMS.txt"),sizes[2],sizes[2],true)).toString().split(/\r?\n/);
          const matches = (name, hash) => {
            const rows = sums.filter(line => line.endsWith("  "+name));
            return rows.length === 1 && rows[0] === hash+"  "+name;
          };
          if (ui.validManifest(version,manifest) && manifest.hosts[target.platform+"-"+target.arch] === host &&
              manifest.size === sizes[1] && matches(ui.manifestFile,ui.sha(raw)) && matches(versioned,manifest.sha256)) {
            candidate.ui = JSON.stringify(manifest);
          }
        } catch { /* The verified installer remains available. */ }
      }
    }
    checked.set(candidate, input);
    return Object.freeze(candidate);
  }

  async function downloadUpdate(candidate) {
    const input = checked.get(candidate);
    if (!input) throw new Error("Expected a checked update candidate");
    const bytes = await read(fetcher, assetUrl(input.release.tag_name, candidate.file),
      candidate.size, candidate.size, true, 300_000);
    if (!verifyCandidate({ ...input, bytes })) throw new Error("Update verification failed");
    return bytes;
  }

  async function downloadUi(candidate) {
    const input = checked.get(candidate);
    if (!input || !candidate.ui) throw Error("Expected a compatible CEF shell package");
    const manifest = JSON.parse(candidate.ui);
    const bytes = await read(fetcher,assetUrl(input.release.tag_name,manifest.file),manifest.size,manifest.size,true);
    ui.verifyPack(manifest.version,manifest,bytes);
    return {manifest, bytes: bytes.toString("utf8")};
  }
  return { checkUpdate, downloadUpdate, downloadUi };
}

module.exports = { ...createUpdateSource(), createUpdateSource };
