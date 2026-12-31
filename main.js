const { app, BrowserWindow, Menu, shell, ipcMain, dialog } = require('electron');
const path = require('path');
const { startServer, killAllActiveJobs } = require('./server');

let mainWindow = null;
let serverInstance = null;

// Enforce single desktop instance
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
}

function buildAppMenu() {
  const template = [
    {
      label: 'File',
      submenu: [
        { label: 'Switch to Compress', accelerator: 'CmdOrCtrl+1', click: () => mainWindow?.webContents.executeJavaScript('window.__sbSetMode && window.__sbSetMode(0)') },
        { label: 'Switch to Trim', accelerator: 'CmdOrCtrl+2', click: () => mainWindow?.webContents.executeJavaScript('window.__sbSetMode && window.__sbSetMode(1)') },
        { label: 'Switch to Convert', accelerator: 'CmdOrCtrl+3', click: () => mainWindow?.webContents.executeJavaScript('window.__sbSetMode && window.__sbSetMode(2)') },
        { type: 'separator' },
        { role: 'quit' }
      ]
    },
    { role: 'editMenu' },
    { role: 'viewMenu' },
    {
      label: 'Help',
      submenu: [
        {
          label: 'About SqueezeBox',
          click: () => dialog.showMessageBox(mainWindow, {
            type: 'info',
            title: 'About SqueezeBox',
            message: `SqueezeBox v${app.getVersion()}`,
            detail: 'Fast, private desktop video utility. All video compression, trimming, and conversion happens locally on your device.'
          })
        }
      ]
    }
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

async function createWindow() {
  const { server, port } = await startServer(0);
  serverInstance = server;

  mainWindow = new BrowserWindow({
    width: 1320,
    height: 860,
    minWidth: 900,
    minHeight: 620,
    title: 'SqueezeBox — Private Video Utility',
    icon: path.join(__dirname, 'build', 'icon.png'),
    backgroundColor: '#0173e8',
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      preload: path.join(__dirname, 'preload.js')
    }
  });

  buildAppMenu();
  mainWindow.loadURL(`http://127.0.0.1:${port}`);

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

ipcMain.handle('reveal-in-folder', (_event, filePath) => {
  if (typeof filePath === 'string' && filePath.length > 0) {
    shell.showItemInFolder(filePath);
    return true;
  }
  return false;
});

ipcMain.handle('get-app-version', () => app.getVersion());

app.whenReady().then(createWindow);

app.on('before-quit', () => {
  killAllActiveJobs();
  if (serverInstance) serverInstance.close();
});

app.on('window-all-closed', () => {
  killAllActiveJobs();
  if (serverInstance) serverInstance.close();
  if (process.platform !== 'darwin') app.quit();
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});
