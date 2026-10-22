const { app, BrowserWindow } = require("electron");
const path = require("node:path");

function createWindow() {
  const win = new BrowserWindow({ width: 1200, height: 800 });
  win.loadFile(path.join(__dirname, "index.html"));
}

app.whenReady().then(createWindow);
