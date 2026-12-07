const fs = require("node:fs");
const { externalWebUrl } = require("../../../src/main/url.js");

const array = value => Array.isArray(value) ? value : [];
const label = (value, limit) => typeof value === "string"
  ? Buffer.from(value.slice(0, limit)).toString() : "";

function entry(value) {
  const url = value?.url;
  if (typeof url !== "string" || Buffer.byteLength(url) > 4096 || Buffer.from(url).toString() !== url ||
      /[\u0080-\u009f]/u.test(url) || !externalWebUrl(url)) return null;
  return { url, title: label(value.title, 200) };
}

function snapshot(state) {
  if (!Array.isArray(state?.spaces) || ![undefined, 1, 2].includes(state.version)) return null;
  const ids = new Set();
  const spaces = [];
  let room = 200;
  for (const space of state.spaces) {
    if (!space || space.private || !Number.isSafeInteger(space.id) ||
        typeof space.name !== "string" || typeof space.color !== "string" ||
        !/^#[0-9a-f]{6}$/i.test(space.color) || space.color.length !== 7) continue;
    if (ids.has(space.id)) return null;
    ids.add(space.id);
    const pinnedTabs = [];
    for (const pin of array(space.pinnedTabs)) {
      const item = entry(pin);
      if (item) pinnedTabs.push(item);
      if (pinnedTabs.length === 100) break;
    }
    const tabs = [];
    if (state.version === 2) {
      for (const tab of array(space.tabs)) {
        if (room === 0) break;
        const item = entry(tab);
        if (!item) continue;
        tabs.push({ ...item, active: tab.active === true });
        room--;
      }
    }
    spaces.push({ id: space.id, name: label(space.name, 40), color: space.color, tabs, pinnedTabs });
    if (spaces.length === 20) break;
  }
  if (!spaces.length) return null;
  return { format: "ownbrowse-cef-session-v1",
    activeSpace: ids.has(state.activeSpace) ? state.activeSpace : spaces[0].id, spaces };
}

try {
  const output = snapshot(JSON.parse(fs.readFileSync(0, "utf8")));
  if (output) process.stdout.write(JSON.stringify(output) + "\n");
  else process.exitCode = 2;
} catch {
  process.exitCode = 2;
}
