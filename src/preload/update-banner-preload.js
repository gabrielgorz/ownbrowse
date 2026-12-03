const { ipcRenderer } = require("electron");

window.addEventListener("DOMContentLoaded", () => {
  for (const button of document.querySelectorAll("button")) {
    button.addEventListener("click", () => ipcRenderer.send("update-banner-action", button.id));
  }
});
