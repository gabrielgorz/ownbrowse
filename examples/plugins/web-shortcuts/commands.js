// Runs isolated: no network, no files, no Node. Only `plugin.*` exists, and every call is checked against the permissions the person approved.
plugin.onCommand(async (id) => {
  if (id === "open-hn") {
    await plugin.tabs.open("https://news.ycombinator.com");           // needs "tabs.control"
  } else if (id === "tab-title") {
    const tab = await plugin.tabs.active();                           // needs "tabs.read"
    await plugin.message(tab ? `${tab.title} (${tab.url})` : "no tab");   // the message shows up with the plugin's name in front
  }
});
