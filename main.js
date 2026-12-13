// main.js - Electron Main Process

const { app, BrowserWindow, ipcMain, dialog } = require('electron');
const path = require('path');
const { execFile } = require('child_process');
const fs = require('fs');
const crypto = require('crypto');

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

function runAdb(args) {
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
        timeout: 15000,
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
    openStorageOnConnect: true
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

// ========== Helpers de caminhos Android ==========
const ANDROID_STORAGE_ROOTS = ['/sdcard', '/storage/emulated/0'];

function normalizeAndroidPath(remotePath) {
  if (typeof remotePath !== 'string' || !remotePath.trim()) {
    throw new Error('Caminho Android inválido.');
  }

  const input = remotePath.trim().replace(/\\/g, '/');

  if (input.includes('\0')) {
    throw new Error('O caminho contém caracteres inválidos.');
  }

  const segments = input.split('/');

  if (segments.includes('..')) {
    throw new Error(
      'Não é permitido navegar para fora do armazenamento interno.'
    );
  }

  const normalized = path.posix.normalize(
    input.startsWith('/')
      ? input
      : `/storage/emulated/0/${input}`
  );

  const allowed = ANDROID_STORAGE_ROOTS.some(root =>
    normalized === root || normalized.startsWith(`${root}/`)
  );

  if (!allowed) {
    throw new Error(
      'Por segurança, o A-Sync permite navegar somente pelo armazenamento interno.'
    );
  }

  return normalized;
}

function parseAndroidLs(output) {
  const files = [];

  const lines = String(output || '').split(/\r?\n/);

  for (const line of lines) {
    if (!line.trim()) continue;

    const separator = line.indexOf('|');

    if (separator === -1) continue;

    const type = line.substring(0, separator);
    const name = line.substring(separator + 1);

    if (!name || name === '.' || name === '..') continue;

    files.push({
      name,
      isDirectory: type === 'd',
      isSymlink: type === 'l',
      size: 0,
      date: ''
    });
  }

  files.sort((a, b) => {
    if (a.isDirectory !== b.isDirectory) {
      return a.isDirectory ? -1 : 1;
    }

    return a.name.localeCompare(b.name, 'pt-BR', {
      numeric: true,
      sensitivity: 'base'
    });
  });

  return files;
}

// ========== IPC: Settings ==========
ipcMain.handle('settings:get', () => loadConfig());

ipcMain.handle('settings:set', (_, partial) => {
  const current = loadConfig();
  const next = { ...current, ...partial };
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
    if (typeof deviceId !== 'string' || !deviceId.trim()) {
      throw new Error('Nenhum dispositivo Android selecionado.');
    }

    const safePath = normalizeAndroidPath(remotePath);

    console.log('[A-Sync] Listando diretório:', safePath);

    const output = await runAdb([
      '-s',
      deviceId,
      'shell',
      'find',
      safePath,
      '-mindepth',
      '1',
      '-maxdepth',
      '1'
    ]);

    const paths = output
      .split(/\r?\n/)
      .map(item => item.trim())
      .filter(Boolean);

    const files = [];

    for (const item of paths) {
      const name = item.substring(item.lastIndexOf('/') + 1);

      if (!name) continue;

      let isDirectory = false;
      let isSymlink = false;

      try {
        const type = await runAdb([
          '-s',
          deviceId,
          'shell',
          'sh',
          '-c',
          `[ -L '${item.replace(/'/g, "'\\''")}' ] && echo LINK || [ -d '${item.replace(/'/g, "'\\''")}' ] && echo DIR || echo FILE`
        ]);

        isSymlink = type.trim() === 'LINK';
        isDirectory = type.trim() === 'DIR';

      } catch (error) {
        console.error(`[A-Sync] Erro ao identificar ${name}:`, error.message);
      }

      files.push({
        name,
        isDirectory,
        isSymlink,
        size: 0,
        date: ''
      });
    }

    files.sort((a, b) => {
      if (a.isDirectory !== b.isDirectory) {
        return a.isDirectory ? -1 : 1;
      }

      return a.name.localeCompare(b.name, 'pt-BR', {
        numeric: true,
        sensitivity: 'base'
      });
    });

    console.log('[A-Sync] Arquivos encontrados:', files);

    return {
      ok: true,
      path: safePath,
      files
    };

  } catch (error) {
    console.error('[A-Sync] Erro ao listar arquivos:', error);

    return {
      ok: false,
      error: error.message
    };
  }
});

function hashFile(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', data => hash.update(data));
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
    candidate = counter === 1 ? `${base}_copy${ext}` : `${base}(${counter})${ext}`;
    counter++;
  }

  return candidate;
}

ipcMain.handle('adb:pullFile', async (_, options) => {
  let tempPath;

  try {
    const { deviceId, remotePath, localDir, filename } = options || {};
    if (typeof deviceId !== 'string' || !deviceId.trim()) throw new Error('Dispositivo não informado.');
    if (typeof localDir !== 'string' || !path.isAbsolute(localDir)) throw new Error('Pasta de destino inválida.');
    if (typeof filename !== 'string' || !filename || filename === '.' || filename === '..' || filename.includes('/') || filename.includes('\\')) {
      throw new Error('Nome de arquivo inválido.');
    }

    const safeRemotePath = normalizeAndroidPath(remotePath);
    fs.mkdirSync(localDir, { recursive: true });

    const remoteFile = path.posix.join(safeRemotePath, filename);
    tempPath = path.join(localDir, `.async_tmp_${crypto.randomUUID()}_${filename}`);

    await runAdb(['-s', deviceId, 'pull', remoteFile, tempPath]);
    const newHash = await hashFile(tempPath);

    const existingFiles = fs.readdirSync(localDir).filter(file => !file.startsWith('.async_tmp_'));
    for (const existing of existingFiles) {
      const existingPath = path.join(localDir, existing);
      try {
        if (!fs.statSync(existingPath).isFile()) continue;
        if (await hashFile(existingPath) === newHash) {
          fs.unlinkSync(tempPath);
          return { ok: true, action: 'skipped', reason: 'same_hash', filename: existing };
        }
      } catch (_) {}
    }

    let finalName = filename;
    if (fs.existsSync(path.join(localDir, finalName))) {
      finalName = getUniqueName(localDir, filename);
    }

    fs.renameSync(tempPath, path.join(localDir, finalName));
    tempPath = null;

    return {
      ok: true,
      action: finalName === filename ? 'copied' : 'copied_renamed',
      filename: finalName,
      original: filename
    };
  } catch (error) {
    if (tempPath && fs.existsSync(tempPath)) {
      try { fs.unlinkSync(tempPath); } catch (_) {}
    }
    return { ok: false, error: error.message };
  }
});
