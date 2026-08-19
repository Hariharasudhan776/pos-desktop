'use strict';

/**
 * Electron main process.
 *
 * Security posture: the renderer runs with nodeIntegration OFF and
 * contextIsolation ON. It has no access to `require`, to the filesystem, or to
 * the database -- it can only call the handful of named channels exposed in
 * preload.js. A till is a shared machine in a public place, and a renderer that
 * could reach the database directly would be one XSS away from being a
 * privilege escalation.
 *
 * `--smoke` boots the window, waits for the renderer to finish loading, checks
 * it rendered, and exits. That makes the Electron layer verifiable in CI
 * instead of only by a human looking at it.
 */

const path = require('path');
const { app, BrowserWindow } = require('electron');
const { registerIpc, disposeIpc } = require('./ipc');

const SMOKE = process.argv.includes('--smoke');
let mainWindow = null;

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1180,
    height: 780,
    show: !SMOKE,
    title: 'pos-desktop',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow.loadFile(path.join(__dirname, '..', '..', 'renderer', 'index.html'));
  return mainWindow;
}

async function runSmokeCheck(win) {
  const failures = [];
  const title = await win.webContents.executeJavaScript('document.title');
  if (!title) failures.push('renderer has no document.title');

  const mounted = await win.webContents.executeJavaScript(
    "Boolean(document.querySelector('#scan') && document.querySelector('#cart'))"
  );
  if (!mounted) failures.push('renderer did not mount the scan input and cart');

  const bridge = await win.webContents.executeJavaScript("typeof window.pos === 'object' && window.pos !== null");
  if (!bridge) failures.push('preload bridge (window.pos) is not exposed to the renderer');

  const leaked = await win.webContents.executeJavaScript("typeof window.require !== 'undefined'");
  if (leaked) failures.push('SECURITY: window.require is reachable from the renderer');

  return failures;
}

app.whenReady().then(async () => {
  registerIpc();
  const win = createWindow();

  if (SMOKE) {
    win.webContents.once('did-finish-load', async () => {
      let failures = ['smoke check did not run'];
      try {
        failures = await runSmokeCheck(win);
      } catch (err) {
        failures = [`smoke check threw: ${err.message}`];
      }
      if (failures.length === 0) {
        console.log('smoke: OK -- window created, renderer mounted, bridge exposed, no node leak');
      } else {
        console.error('smoke: FAILED');
        for (const f of failures) console.error(`  - ${f}`);
      }
      await disposeIpc();
      app.exit(failures.length === 0 ? 0 : 1);
    });
  }
});

app.on('window-all-closed', async () => {
  await disposeIpc();
  if (process.platform !== 'darwin') app.quit();
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});
