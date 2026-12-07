// Run with: npx electron test/librarypages.presentation.cjs
const { app, BrowserWindow, nativeTheme } = require("electron");
const { mkdtempSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { libraryHtml } = require("../src/main/librarypages.js");

const profile = mkdtempSync(join(tmpdir(), "ownbrowse-library-fixture-"));
app.setPath("userData", profile);
app.setPath("sessionData", profile);
app.on("quit", () => rmSync(profile, { recursive: true, force: true, maxRetries: 5 }));

async function fixture(win, page, data, check) {
  const bridge = `<script>
    const data = ${JSON.stringify(data)}, calls = [];
    let changed, refuse;
    window.library = {
      call(verb, arg) {
        calls.push({ verb, arg });
        return Promise.resolve({ ok: verb !== refuse, data });
      },
      onChange(fn) { changed = fn; },
    };
    const assert = (value, message) => { if (!value) throw new Error(message); };
    const find = (tag, label) => [...document.querySelectorAll(tag)].find(e => e.textContent === label);
    const tick = () => new Promise(resolve => setTimeout(resolve, 0));
    const search = async value => {
      const field = document.querySelector("#q");
      field.focus();
      field.value = value;
      field.dispatchEvent(new Event("input"));
      await tick();
    };
  </script>`;
  const html = libraryHtml({ tr: s => s, page }).replace("<script>", bridge + "<script>");
  await win.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(html));
  await win.webContents.executeJavaScript(`(${check})()`);
}

const url = "https://fixture.test/" + "x".repeat(160);
app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 320, height: 620, show: true, webPreferences: { sandbox: true, contextIsolation: true } });
  nativeTheme.themeSource = "dark";
  await fixture(win, "bookmarks", {
    folders: [{ id: "f1", parent: "", name: "Projects", path: "Projects" }, { id: "f2", parent: "f1", name: "Archive", path: "Projects / Archive" }, { id: "f3", parent: "", name: "General", path: "General" }],
    items: [{ title: "Fixture article", url, folder: "f2", path: "Projects / Archive" }],
  }, async () => {
    assert(document.querySelectorAll(".row").length === 4, "Only folders and bookmarks count as rows");
    const folder = find("summary", "Projects");
    const nested = find("summary", "Archive");
    assert(folder && nested && !folder.parentElement.open && !nested.parentElement.open, "Folders start collapsed");
    folder.click();
    assert(folder.parentElement.open && !nested.parentElement.open, "Opening parent keeps child collapsed");
    nested.click();
    nested.focus();
    await changed();
    assert(document.activeElement === find("summary", "Archive") && document.activeElement.parentElement.open, "Refresh keeps folder expansion and focus");
    await search("fixture article");
    const title = find("button", "Fixture article");
    assert(title?.getClientRects().length && document.querySelector("#out").innerText.includes("Projects / Archive"), "Search reveals title and path without opening folders");
    title.click();
    assert(calls.at(-1).verb === "open" && calls.at(-1).arg.mode === "tab", "Bookmark title opens in a new tab");
    await search("");
    assert(find("summary", "Archive").parentElement.open, "Search does not reset folder expansion");
    const more = find("summary", "More actions");
    assert(more?.getAttribute("aria-label")?.includes("Projects"), "Disclosure identifies the item it acts on");
    more.click();
    const articleMore = find("button", "Fixture article").closest(".row").querySelector("summary");
    articleMore.click();
    const urlText = articleMore.parentElement.querySelector(".u");
    assert(urlText?.getClientRects().length && document.documentElement.scrollWidth <= innerWidth, "Long details do not overflow the narrow viewport");
    const rename = more.parentElement.querySelector("input");
    rename.value = "Renamed";
    refuse = "folder-rename";
    find("button", "Rename").click();
    await tick();
    assert(calls.some(c => c.verb === "folder-rename" && c.arg.id === "f1"), "Rename routes to the containing folder");
    assert(document.body.innerText.includes("Failed") && document.contains(rename) && rename.value === "Renamed", "A refused rename shows its failure and keeps the draft");
    refuse = null;
    const move = find("summary", "More actions").parentElement.querySelector("select");
    move.focus();
    const destinations = [...move.options].map(option => option.value);
    assert(destinations.includes("f3") && !destinations.includes("f1") && !destinations.includes("f2"), "The move picker excludes the current folder and descendants");
    assert(getComputedStyle(document.documentElement).colorScheme === "dark", "Dark theme");
  });

  nativeTheme.themeSource = "light";
  await fixture(win, "history", { items: [{ title: "Fixture visit", url, t: 1700000000000, day: "2023-11-14" }] }, async () => {
    assert(document.querySelector("h2") && find("button", "Fixture visit"), "History groups visits by day and makes title actionable");
    const clear = find("button", "Clear all history");
    clear.focus();
    clear.click();
    assert(!calls.some(c => c.verb === "clear"), "First clear click must not execute");
    document.querySelector("#q").focus();
    clear.focus();
    clear.click();
    assert(!calls.some(c => c.verb === "clear"), "Leaving the confirmation disarms it");
    clear.click();
    assert(calls.filter(c => c.verb === "clear").length === 1, "Second click on the same armed control executes once");
    assert(getComputedStyle(document.documentElement).colorScheme === "light", "Light theme");
  });

  await fixture(win, "downloads", { items: [
    { id: 1, name: "Report.pdf", state: "completed", canOpen: true, total: 100 },
    { id: 2, name: "Program.sh", state: "completed", canOpen: false },
    { id: 3, name: "Incoming.zip", state: "downloading", total: 100, received: 25 },
    { id: 4, name: "Broken.zip", state: "failed" },
  ] }, async () => {
    const report = find("button", "Report.pdf");
    assert(report && !find("button", "Program.sh"), "Only safe completed files open from their title");
    report.click();
    assert(calls.at(-1).verb === "open" && calls.at(-1).arg.id === 1, "Download open uses the bridge id");
    assert(document.querySelector("progress")?.value === 25 && document.querySelector("#out").innerText.includes("Failed"), "Progress and failure are visible without disclosure");
    const more = find("summary", "More actions");
    more.click();
    const show = find("button", "Show in folder");
    show.focus();
    data.items[2].received = 50;
    await changed();
    assert(document.activeElement.textContent === "Show in folder" && document.activeElement.getClientRects().length, "Progress updates preserve focus and open actions");
    assert(document.querySelector("progress").value === 50, "Progress refreshes");
    await search("report pdf");
    assert(document.querySelector("#out").innerText.includes("Report.pdf") && !document.querySelector("#out").innerText.includes("Broken.zip"), "Download search matches multiple terms regardless of punctuation");
    await search("s");
    assert(document.querySelector("#out").innerText.includes("Program.sh") && !document.querySelector("#out").innerText.includes("Report.pdf"), "Download search keeps a single s term");
    await search("broken");
    assert(document.querySelector("#out").innerText.includes("Broken.zip") && !document.querySelector("#out").innerText.includes("Report.pdf"), "Download search filters locally");
  });
  win.destroy();
  console.log("Library presentation fixtures passed");
}).then(() => app.quit(), error => {
  console.error(error.message);
  for (const win of BrowserWindow.getAllWindows()) win.destroy();
  app.exit(1);
});
