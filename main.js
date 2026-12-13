const { app, BrowserWindow, ipcMain, dialog } = require('electron');
const path = require('path');
const { execFile } = require('child_process');
const fs = require('fs');
const crypto = require('crypto');

let mainWindow;

function getAdbPath() {
  const devPath = path.join(__dirname, 'platform-tools', 'adb');
  const prodPath = path.join(process.resourcesPath, 'platform-tools', 'adb');
  if (fs.existsSync(devPath)) return devPath;
  if (fs.existsSync(prodPath)) return prodPath;
  return 'adb';
}

function runAdb(args) {
  return new Promise((resolve, reject) => {
    const adb = getAdbPath();
    execFile(adb, args, { maxBuffer: 1024 * 1024 * 10 }, (error, stdout, stderr) => {
      if (error) {
        reject(new Error(stderr || error.message));
        return;
      }
      resolve(stdout.trim());
    });
  });
}

// ========== Settings ==========
function getConfigPath() {
  return path.join(app.getPath('userData'), 'config.json');
}

function loadConfig() {
  const defaults = {
    autoSyncAll: false,           // sincroniza Internal Storage inteira
    defaultRemotePath: '/sdcard/DCIM/Camera'
  };
  try {
    const p = getConfigPath();
    if (fs.existsSync(p)) {
      return { ...defaults, ...JSON.parse(fs.readFileSync(p, 'utf8')) };
    }
  } catch (_) {}
  return defaults;
}

function saveConfig(config) {
  const p = getConfigPath();
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify(config, null, 2), 'utf8');
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 980,
    height: 680,
    minWidth: 800,
    minHeight: 560,
    titleBarStyle: 'hiddenInset',
    backgroundColor: '#0f1117',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });

  mainWindow.loadFile(path.join(__dirname, 'src', 'index.html'));

  if (!app.isPackaged) {
    mainWindow.webContents.openDevTools({ mode: 'detach' });
  }
}

app.whenReady().then(createWindow);

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});

// ========== IPC ==========

ipcMain.handle('settings:get', () => {
  return loadConfig();
});

ipcMain.handle('settings:set', (_, partial) => {
  const current = loadConfig();
  const next = { ...current, ...partial };
  saveConfig(next);
  return next;
});

ipcMain.handle('adb:devices', async () => {
  try {
    const output = await runAdb(['devices', '-l']);
    const lines = output.split('\n').slice(1);
    const devices = [];

    for (const line of lines) {
      if (!line.trim()) continue;
      const parts = line.trim().split(/\s+/);
      if (parts[1] !== 'device') continue;

      const id = parts[0];
      let model = 'Dispositivo Android';
      let product = '';
      let device = '';

      for (const p of parts) {
        if (p.startsWith('model:')) model = p.replace('model:', '').replace(/_/g, ' ');
        if (p.startsWith('product:')) product = p.replace('product:', '');
        if (p.startsWith('device:')) device = p.replace('device:', '');
      }

      let androidVersion = '';
      let brand = '';
      try {
        androidVersion = await runAdb(['-s', id, 'shell', 'getprop', 'ro.build.version.release']);
        brand = await runAdb(['-s', id, 'shell', 'getprop', 'ro.product.brand']);
      } catch (_) {}

      devices.push({
        id,
        model: model || device || product || 'Android Device',
        brand: brand || '',
        androidVersion: androidVersion || '?',
        isTablet: /tablet|pad/i.test(model + product + device)
      });
    }

    return { ok: true, devices };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

ipcMain.handle('dialog:selectFolder', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ['openDirectory', 'createDirectory']
  });
  if (result.canceled || !result.filePaths.length) return null;
  return result.filePaths[0];
});

ipcMain.handle('adb:listFiles', async (_, deviceId, remotePath) => {
  try {
    const output = await runAdb(['-s', deviceId, 'shell', 'ls', '-la', remotePath]);
    const lines = output.split('\n');
    const files = [];

    for (const line of lines) {
      const match = line.match(/^([d-])([rwx-]+)\s+\d+\s+\S+\s+\S+\s+(\d+)\s+(\S+\s+\S+)\s+(.+)$/);
      if (!match) continue;
      const [, type, , size, date, name] = match;
      if (name === '.' || name === '..') continue;
      files.push({
        name,
        isDirectory: type === 'd',
        size: parseInt(size, 10) || 0,
        date
      });
    }

    return { ok: true, files };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

function hashFile(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (data) => hash.update(data));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

function getUniqueName(destDir, filename) {
  const ext = path.extname(filename);
  const base = path.basename(filename, ext);
  let candidate = filename;
  let counter = 1;

  while (fs.existsSync(path.join(destDir, candidate))) {
    if (counter === 1) {
      candidate = `${base}_copy${ext}`;
    } else {
      candidate = `${base}(${counter})${ext}`;
    }
    counter++;
  }
  return candidate;
}

ipcMain.handle('adb:pullFile', async (event, { deviceId, remotePath, localDir, filename }) => {
  try {
    const remoteFile = path.posix.join(remotePath, filename);
    const tempPath = path.join(localDir, `.tmp_${filename}`);

    await runAdb(['-s', deviceId, 'pull', remoteFile, tempPath]);
    const newHash = await hashFile(tempPath);

    const existingFiles = fs.readdirSync(localDir).filter(f => !f.startsWith('.tmp_'));
    for (const existing of existingFiles) {
      const existingPath = path.join(localDir, existing);
      if (!fs.statSync(existingPath).isFile()) continue;
      try {
        const existingHash = await hashFile(existingPath);
        if (existingHash === newHash) {
          fs.unlinkSync(tempPath);
          return { ok: true, action: 'skipped', reason: 'same_hash', filename: existing };
        }
      } catch (_) {}
    }

    let finalName = filename;
    const finalPath = path.join(localDir, finalName);
    if (fs.existsSync(finalPath)) {
      finalName = getUniqueName(localDir, filename);
    }

    fs.renameSync(tempPath, path.join(localDir, finalName));

    return {
      ok: true,
      action: finalName === filename ? 'copied' : 'copied_renamed',
      filename: finalName,
      original: filename
    };
  } catch (err) {
    const tempPath = path.join(localDir, `.tmp_${filename}`);
    if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath);
    return { ok: false, error: err.message };
  }
});
