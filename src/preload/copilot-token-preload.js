const { ipcRenderer } = require("electron");

window.addEventListener("DOMContentLoaded", () => {
  const form = document.querySelector("form"), field = form.querySelector("input");
  function save(value) {
    field.value = "";
    ipcRenderer.invoke("copilot-token-save", value).then(ok => {
      if (!ok) document.querySelector("#invalid").hidden = false;
    });
  }
  form.addEventListener("submit", event => { event.preventDefault(); if (field.value) save(field.value); });
  document.querySelector("#clear").addEventListener("click", () => save(""));
});
