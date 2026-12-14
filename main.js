// main.js - Electron Main Process

const { app, BrowserWindow, ipcMain, dialog } = require('electron');
const path = require('path');
const { execFile } = require('child_process');
const fs = require('fs');

const { createAndroidClient, normalizeAndroidPath } = require('./core/android');
const { createOperationHistory } = require('./core/operation-history');
const { createFileIndex } = require('./core/file-index');
const { runSync } = require('./core/copy-engine');
const { normalizePolicy } = require('./core/conflict-manager');

let mainWindow;

function getAdbPath() {
  const executable = process.platform === 'win32' ? 'adb.exe' : 'adb';

  const platformNames = process.platform === 'darwin'
    ? ['mac', 'darwin']
    : process.platform === 'win32'
      ? ['windows', 'win32']
      : ['linux'];

  const candidates = [];

  for (const platformName of platformNames) {
    candidates.push(
      path.join(__dirname, 'platform-tools', platformName, executable)
    );

    if (app.isPackaged) {
      candidates.push(
        path.join(process.resourcesPath, 'platform-tools', platformName, executable)
      );
    }
  }

  if (process.platform === 'linux') {
    candidates.unshift(
      path.join(__dirname, 'platform-tools', executable)
    );

    if (app.isPackaged) {
      candidates.unshift(
        path.join(process.resourcesPath, 'platform-tools', executable)
      );
    }
  }

  const bundledAdb = candidates.find(candidate => fs.existsSync(candidate));

  if (bundledAdb) {
    return bundledAdb;
  }

  if (process.platform === 'darwin') {
    const macPaths = [
      '/opt/homebrew/bin/adb',
      '/usr/local/bin/adb',
      path.join(app.getPath('home'), 'Library/Android/sdk/platform-tools/adb')
    ];

    const installedAdb = macPaths.find(candidate => fs.existsSync(candidate));

    if (installedAdb) {
      return installedAdb;
    }
  }

  return executable;
}

function runAdb(args, options = {}) {
  return new Promise((resolve, reject) => {
    const adb = getAdbPath();

    console.log('[A-Sync] Executável ADB:', adb);
    console.log('[A-Sync] Executando:', args);

    const extraPath = process.platform === 'darwin'
      ? ':/opt/homebrew/bin:/usr/local/bin'
      : '';

    execFile(
      adb,
      args,
      {
        maxBuffer: 1024 * 1024 * 50,
        timeout: options.timeout === undefined ? 15000 : options.timeout,
        killSignal: 'SIGTERM',
        env: {
          ...process.env,
          PATH: `${process.env.PATH || ''}${extraPath}`
        }
      },
      (error, stdout, stderr) => {
        if (error) {
          console.error('[A-Sync] Erro ADB:', stderr || error.message);

          reject(
            new Error(
              (stderr || error.message || 'Falha ao executar ADB').trim()
            )
          );

          return;
        }

        resolve(stdout.trim());
      }
    );
  });
}

// ========== Settings ==========
function getConfigPath() {
  return path.join(app.getPath('userData'), 'config.json');
}

function loadConfig() {
  const defaults = {
    autoSyncAll: false,
    defaultRemotePath: '/sdcard/DCIM/Camera',
    openStorageOnConnect: true,
    conflictPolicy: 'keep_both'
  };

  try {
    const configPath = getConfigPath();
    if (fs.existsSync(configPath)) {
      return { ...defaults, ...JSON.parse(fs.readFileSync(configPath, 'utf8')) };
    }
  } catch (error) {
    console.error('Não foi possível carregar as configurações:', error);
  }

  return defaults;
}

function saveConfig(config) {
  const configPath = getConfigPath();
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  fs.writeFileSync(configPath, JSON.stringify(config, null, 2), 'utf8');
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1080,
    height: 780,
    minWidth: 820,
    minHeight: 620,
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

// ========== Core (sem dependência do Electron) ==========
const android = createAndroidClient({ run: runAdb });

let historyStore = null;
let indexStore = null;

function getStores() {
  if (!historyStore) {
    const dataDir = app.getPath('userData');
    historyStore = createOperationHistory(path.join(dataDir, 'history', 'operations.jsonl'));
    indexStore = createFileIndex(path.join(dataDir, 'metadata', 'files.json'));
  }
  return { history: historyStore, index: indexStore };
}

// ========== IPC: Settings ==========
ipcMain.handle('settings:get', () => loadConfig());

ipcMain.handle('settings:set', (_, partial) => {
  const current = loadConfig();
  const next = { ...current, ...partial };
  next.conflictPolicy = normalizePolicy(next.conflictPolicy);
  saveConfig(next);
  return next;
});

// ========== IPC: Android devices ==========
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

      for (const part of parts) {
        if (part.startsWith('model:')) model = part.slice(6).replace(/_/g, ' ');
        if (part.startsWith('product:')) product = part.slice(8);
        if (part.startsWith('device:')) device = part.slice(7);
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
        brand,
        androidVersion: androidVersion || '?',
        isTablet: /tablet|pad/i.test(`${model} ${product} ${device}`)
      });
    }

    return { ok: true, devices };
  } catch (error) {
    return { ok: false, error: error.message };
  }
});

ipcMain.handle('adb:getStorage', async (_, deviceId) => {
  try {
    if (typeof deviceId !== 'string' || !deviceId.trim()) {
      throw new Error('Dispositivo Android não informado.');
    }

    const candidates = [
      '/storage/emulated/0',
      '/storage/self/primary'
    ];

    for (const remotePath of candidates) {
      try {
        const output = await runAdb([
          '-s',
          deviceId,
          'shell',
          'test',
          '-d',
          remotePath,
          '&&',
          'echo',
          'OK'
        ]);

        if (output.includes('OK')) {
          return {
            ok: true,
            path: remotePath,
            resolvedPath: remotePath
          };
        }
      } catch (_) {}
    }

    throw new Error('Não foi possível localizar o armazenamento interno.');
  } catch (error) {
    return {
      ok: false,
      error: error.message
    };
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
    const { path: safePath, entries } = await android.listDirectory(deviceId, remotePath);

    return { ok: true, path: safePath, files: entries };
  } catch (error) {
    console.error('[A-Sync] Erro ao listar arquivos:', error);

    return { ok: false, error: error.message };
  }
});

// ========== IPC: Sincronização (a lógica vive em core/) ==========
let activeSync = null;

ipcMain.handle('sync:start', async (event, options) => {
  if (activeSync) {
    return { ok: false, error: 'Já existe uma sincronização em andamento.' };
  }

  const state = { cancelled: false };
  activeSync = state;

  try {
    const { deviceId, sourceRoot, selectedPaths, destinationRoot } = options || {};

    if (typeof deviceId !== 'string' || !deviceId.trim()) throw new Error('Dispositivo não informado.');
    if (typeof destinationRoot !== 'string' || !path.isAbsolute(destinationRoot)) {
      throw new Error('Pasta de destino inválida.');
    }
    if (!Array.isArray(selectedPaths) || !selectedPaths.length) {
      throw new Error('Nenhum item selecionado.');
    }

    const safeRoot = normalizeAndroidPath(sourceRoot);
    const safeSelected = selectedPaths.map(normalizeAndroidPath);
    const policy = normalizePolicy(options.conflictPolicy || loadConfig().conflictPolicy);

    const { history, index } = getStores();

    return await runSync(
      { android, history, index },
      {
        deviceId,
        sourceRoot: safeRoot,
        selectedPaths: safeSelected,
        destinationRoot,
        conflictPolicy: policy
      },
      {
        isCancelled: () => state.cancelled,
        onProgress: progress => {
          if (!event.sender.isDestroyed()) event.sender.send('sync:progress', progress);
        }
      }
    );
  } catch (error) {
    console.error('[A-Sync] Erro na sincronização:', error);
    return { ok: false, error: error.message };
  } finally {
    activeSync = null;
  }
});

ipcMain.handle('sync:cancel', () => {
  if (!activeSync) return false;
  activeSync.cancelled = true;
  return true;
});

ipcMain.handle('history:get', (_, limit) => {
  const safeLimit = Number.isInteger(limit) && limit > 0 ? Math.min(limit, 1000) : 200;
  return getStores().history.read({ limit: safeLimit });
});
