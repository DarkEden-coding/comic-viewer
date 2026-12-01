'use strict';

const { BrowserWindow, ipcMain } = require('electron');

/** Run close, minimize, full-screen, and zoom requests from the custom macOS buttons. */
function registerWindowControlHandlers() {
  ipcMain.on('window-control', (event, action) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win) return;
    if (action === 'close') win.close();
    else if (action === 'minimize' && !win.isFullScreen()) win.minimize();
    else if (action === 'fullscreen') win.setFullScreen(!win.isFullScreen());
    else if (action === 'zoom' && !win.isFullScreen()) {
      if (win.isMaximized()) win.unmaximize();
      else win.maximize();
    }
  });
}

/** Hide the native traffic lights and keep the renderer told about focus and full screen. */
function attachMacWindowControls(win) {
  const hideNative = () => win.setWindowButtonVisibility(false);
  const sendState = () => {
    if (win.isDestroyed()) return;
    win.webContents.send('window-state', { focused: win.isFocused(), fullScreen: win.isFullScreen() });
  };
  hideNative();
  win.on('focus', sendState);
  win.on('blur', sendState);
  win.on('enter-full-screen', sendState);
  // macOS shows the native buttons again after leaving full screen.
  win.on('leave-full-screen', () => { hideNative(); sendState(); });
  win.webContents.on('did-finish-load', sendState);
}

module.exports = { registerWindowControlHandlers, attachMacWindowControls };
