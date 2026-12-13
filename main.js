const { app, BrowserWindow, ipcMain, dialog } = require('electron');
const path = require('path');
const { execFile } = require('child_process');
const fs = require('fs');
const crypto = require('crypto');

let mainWindow;

function getAdbPath() {
  // Em desenvolvimento
  const devPath = path.join(__dirname, 'platform-tools', 'adb');
  // No app empacotado
  const prodPath = path.join(process.resourcesPath, 'platform-tools', 'adb');

  if (fs.existsSync(devPath)) return devPath;
  if (fs.existsSync(prodPath)) return prodPath;
  return 'adb'; // fallback pro PATH do sistema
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

  // Abre DevTools em desenvolvimento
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

// Lista dispositivos conectados
ipcMain.handle('adb:devices', async () => {
  try {
    const output = await runAdb(['devices', '-l']);
    const lines = output.split('\n').slice(1); // remove header
    const devices = [];

    for (const line of lines) {
      if (!line.trim()) continue;
      const parts = line.trim().split(/\s+/);
      if (parts[1] !== 'device') continue; // só dispositivos autorizados

      const id = parts[0];
      let model = 'Dispositivo Android';
      let product = '';
      let device = '';

      for (const p of parts) {
        if (p.startsWith('model:')) model = p.replace('model:', '').replace(/_/g, ' ');
        if (p.startsWith('product:')) product = p.replace('product:', '');
        if (p.startsWith('device:')) device = p.replace('device:', '');
      }

      // Tenta pegar mais info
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

// Escolher pasta de destino
ipcMain.handle('dialog:selectFolder', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ['openDirectory', 'createDirectory']
  });
  if (result.canceled || !result.filePaths.length) return null;
  return result.filePaths[0];
});

// Lista arquivos de uma pasta no Android
ipcMain.handle('adb:listFiles', async (_, deviceId, remotePath) => {
  try {
    const output = await runAdb(['-s', deviceId, 'shell', 'ls', '-la', remotePath]);
    const lines = output.split('\n');
    const files = [];

    for (const line of lines) {
      // formato típico: -rw-rw---- 1 u0_a123 media_rw 1234567 2024-01-01 12:00 filename.jpg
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

// Calcula hash SHA-256 de um arquivo local
function hashFile(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (data) => hash.update(data));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

// Gera nome único se já existir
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

// Copia um arquivo do Android com verificação de hash
ipcMain.handle('adb:pullFile', async (event, { deviceId, remotePath, localDir, filename }) => {
  try {
    const remoteFile = path.posix.join(remotePath, filename);
    const tempPath = path.join(localDir, `.tmp_${filename}`);

    // 1. Baixa pro arquivo temporário
    await runAdb(['-s', deviceId, 'pull', remoteFile, tempPath]);

    // 2. Calcula hash do arquivo baixado
    const newHash = await hashFile(tempPath);

    // 3. Verifica se já existe algum arquivo com o mesmo hash na pasta
    const existingFiles = fs.readdirSync(localDir).filter(f => !f.startsWith('.tmp_'));
    for (const existing of existingFiles) {
      const existingPath = path.join(localDir, existing);
      if (!fs.statSync(existingPath).isFile()) continue;

      try {
        const existingHash = await hashFile(existingPath);
        if (existingHash === newHash) {
          // Mesmo conteúdo → descarta o temp e pula
          fs.unlinkSync(tempPath);
          return { ok: true, action: 'skipped', reason: 'same_hash', filename: existing };
        }
      } catch (_) {}
    }

    // 4. Decide o nome final
    let finalName = filename;
    const finalPath = path.join(localDir, finalName);

    if (fs.existsSync(finalPath)) {
      // Nome existe mas hash diferente → gera nome único
      finalName = getUniqueName(localDir, filename);
    }

    // 5. Move o temp pro nome final
    fs.renameSync(tempPath, path.join(localDir, finalName));

    return {
      ok: true,
      action: finalName === filename ? 'copied' : 'copied_renamed',
      filename: finalName,
      original: filename
    };
  } catch (err) {
    // Limpa temp se existir
    const tempPath = path.join(localDir, `.tmp_${filename}`);
    if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath);

    return { ok: false, error: err.message };
  }
});
