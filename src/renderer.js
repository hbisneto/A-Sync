const $ = selector => document.querySelector(selector);

const el = {
  deviceEmpty: $('#device-empty'),
  deviceInfo: $('#device-info'),
  deviceIcon: $('#device-icon'),
  deviceName: $('#device-name'),
  deviceMeta: $('#device-meta'),
  remotePath: $('#remote-path'),
  localPath: $('#local-path'),
  btnSelectFolder: $('#btn-select-folder'),
  btnSync: $('#btn-sync'),
  btnRefresh: $('#btn-refresh'),
  btnBrowserRefresh: $('#btn-browser-refresh'),
  btnUp: $('#btn-up'),
  btnOpenPath: $('#btn-open-path'),
  btnGoPath: $('#btn-go-path'),
  btnClearLog: $('#btn-clear-log'),
  btnSettings: $('#btn-settings'),
  btnCloseSettings: $('#btn-close-settings'),
  btnSaveSettings: $('#btn-save-settings'),
  settingsModal: $('#settings-modal'),
  settingOpenStorage: $('#setting-open-storage'),
  breadcrumb: $('#breadcrumb'),
  fileList: $('#file-list'),
  browserFooter: $('#browser-footer'),
  log: $('#log')
};

// const STORAGE_ROOT = '/sdcard';
const STORAGE_ROOT = '/storage/emulated/0';
let currentDevice = null;
let currentRemotePath = STORAGE_ROOT;
let isSyncing = false;
let isBrowsing = false;
let settings = { openStorageOnConnect: true };

function log(message, type = '') {
  const entry = document.createElement('div');
  entry.className = `entry ${type}`;
  const time = new Date().toLocaleTimeString('pt-BR', {
    hour: '2-digit', minute: '2-digit', second: '2-digit'
  });
  entry.textContent = `[${time}] ${message}`;
  el.log.appendChild(entry);
  el.log.scrollTop = el.log.scrollHeight;
}

function updateButtons() {
  el.btnSync.disabled = !currentDevice || !el.localPath.value || isSyncing || isBrowsing;
  el.btnUp.disabled = !currentDevice || currentRemotePath === STORAGE_ROOT || isBrowsing;
  el.btnBrowserRefresh.disabled = !currentDevice || isBrowsing;
  el.btnOpenPath.disabled = !currentDevice || isBrowsing;
  el.btnGoPath.disabled = !currentDevice || isBrowsing;
}

function setEmptyBrowser(message) {
  el.fileList.replaceChildren();
  const empty = document.createElement('div');
  empty.className = 'file-empty';
  empty.textContent = message;
  el.fileList.appendChild(empty);
  el.browserFooter.textContent = 'Nenhum item';
}

function formatSize(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '—';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value.toLocaleString('pt-BR', { maximumFractionDigits: 1 })} ${units[unit]}`;
}

function joinRemotePath(parent, child) {
  return `${parent.replace(/\/$/, '')}/${child}`;
}

function renderBreadcrumb(remotePath) {
  el.breadcrumb.replaceChildren();

  const rootButton = document.createElement('button');
  rootButton.className = remotePath === STORAGE_ROOT ? 'breadcrumb-current' : 'breadcrumb-link';
  rootButton.textContent = 'Internal Storage';
  rootButton.addEventListener('click', () => navigateAndroid(STORAGE_ROOT));
  el.breadcrumb.appendChild(rootButton);

  const relative = remotePath === STORAGE_ROOT ? '' : remotePath.slice(STORAGE_ROOT.length).replace(/^\//, '');
  let accumulated = STORAGE_ROOT;

  for (const segment of relative.split('/').filter(Boolean)) {
    const separator = document.createElement('span');
    separator.className = 'breadcrumb-separator';
    separator.textContent = '›';
    el.breadcrumb.appendChild(separator);

    accumulated = joinRemotePath(accumulated, segment);
    const isCurrent = accumulated === remotePath;
    const button = document.createElement('button');
    button.className = isCurrent ? 'breadcrumb-current' : 'breadcrumb-link';
    button.textContent = segment;
    const target = accumulated;
    button.addEventListener('click', () => navigateAndroid(target));
    el.breadcrumb.appendChild(button);
  }
}

function renderFiles(files) {
  el.fileList.replaceChildren();

  if (!files.length) {
    setEmptyBrowser('Esta pasta está vazia.');
    return;
  }

  for (const file of files) {
    const row = document.createElement('button');
    row.type = 'button';
    row.className = `file-row${file.isDirectory ? ' directory' : ''}`;
    row.disabled = file.isSymlink;

    const icon = document.createElement('span');
    icon.className = 'file-icon';
    icon.textContent = file.isDirectory ? '📁' : file.isSymlink ? '↗' : '📄';

    const name = document.createElement('span');
    name.className = 'file-name';
    name.textContent = file.name;
    name.title = file.name;

    const date = document.createElement('span');
    date.className = 'file-date';
    date.textContent = file.date || '—';

    const size = document.createElement('span');
    size.className = 'file-size';
    size.textContent = file.isDirectory ? 'Pasta' : formatSize(file.size);

    row.append(icon, name, date, size);

    if (file.isDirectory) {
      row.addEventListener('click', () => navigateAndroid(joinRemotePath(currentRemotePath, file.name)));
    }

    el.fileList.appendChild(row);
  }

  const folders = files.filter(file => file.isDirectory).length;
  const regularFiles = files.filter(file => !file.isDirectory && !file.isSymlink).length;
  el.browserFooter.textContent = `${folders} pasta(s) · ${regularFiles} arquivo(s)`;
}

async function navigateAndroid(remotePath, options = {}) {
  if (!currentDevice || isBrowsing) return;

  isBrowsing = true;
  updateButtons();
  el.fileList.innerHTML = '<div class="file-empty">Carregando diretório...</div>';

  try {
    const result = await window.api.listFiles(currentDevice.id, remotePath);
    if (!result.ok) {
      setEmptyBrowser(`Não foi possível abrir esta pasta: ${result.error}`);
      log(`Erro ao listar ${remotePath}: ${result.error}`, 'error');
      return;
    }

    currentRemotePath = result.path;
    el.remotePath.value = currentRemotePath;
    renderBreadcrumb(currentRemotePath);
    renderFiles(result.files);

    if (!options.silent) log(`Diretório aberto: ${currentRemotePath}`, 'success');
  } catch (error) {
    setEmptyBrowser(`Erro inesperado: ${error.message}`);
    log(`Falha na navegação: ${error.message}`, 'error');
  } finally {
    isBrowsing = false;
    updateButtons();
  }
}

async function loadSettings() {
  try {
    settings = { ...settings, ...(await window.api.getSettings()) };
    el.settingOpenStorage.checked = settings.openStorageOnConnect !== false;
  } catch (error) {
    log(`Não foi possível carregar configurações: ${error.message}`, 'warning');
  }
}

function openSettings() {
  el.settingOpenStorage.checked = settings.openStorageOnConnect !== false;
  el.settingsModal.classList.remove('hidden');
}

function closeSettings() {
  el.settingsModal.classList.add('hidden');
}

async function saveSettings() {
  try {
    settings = await window.api.setSettings({
      openStorageOnConnect: el.settingOpenStorage.checked
    });
    closeSettings();
    log('Configurações salvas.', 'success');
  } catch (error) {
    log(`Erro ao salvar configurações: ${error.message}`, 'error');
  }
}

async function refreshDevices() {
  if (isSyncing) return;
  el.btnRefresh.disabled = true;

  try {
    const result = await window.api.getDevices();
    if (!result.ok) {
      log(`Erro ao listar dispositivos: ${result.error}`, 'error');
      currentDevice = null;
      el.deviceEmpty.classList.remove('hidden');
      el.deviceInfo.classList.add('hidden');
      setEmptyBrowser('Não foi possível consultar os dispositivos ADB.');
      updateButtons();
      return;
    }

    if (!result.devices.length) {
      const hadDevice = !!currentDevice;
      currentDevice = null;
      el.deviceEmpty.classList.remove('hidden');
      el.deviceInfo.classList.add('hidden');
      setEmptyBrowser('Conecte um dispositivo Android para visualizar as pastas.');
      if (hadDevice) log('Dispositivo desconectado.', 'warning');
      updateButtons();
      return;
    }

    const nextDevice = result.devices[0];
    const changed = !currentDevice || currentDevice.id !== nextDevice.id;
    currentDevice = nextDevice;

    el.deviceEmpty.classList.add('hidden');
    el.deviceInfo.classList.remove('hidden');
    el.deviceIcon.textContent = currentDevice.isTablet ? '📟' : '📱';
    el.deviceName.textContent = currentDevice.brand
      ? `${currentDevice.brand} ${currentDevice.model}`
      : currentDevice.model;
    el.deviceMeta.textContent = `Android ${currentDevice.androidVersion} · ${currentDevice.id}`;

    if (changed) {
      log(`Dispositivo conectado: ${el.deviceName.textContent}`, 'success');
      if (settings.openStorageOnConnect !== false) {
        const storage = await window.api.getStorage(currentDevice.id);
        if (!storage.ok) {
          log(`Não foi possível identificar o armazenamento: ${storage.error}`, 'warning');
        }
        await navigateAndroid(STORAGE_ROOT, { silent: true });
      }
    }
  } catch (error) {
    log(`Falha ao atualizar dispositivos: ${error.message}`, 'error');
  } finally {
    el.btnRefresh.disabled = false;
    updateButtons();
  }
}

async function selectFolder() {
  const folder = await window.api.selectFolder();
  if (folder) {
    el.localPath.value = folder;
    log(`Pasta de destino: ${folder}`, 'info');
    updateButtons();
  }
}

async function startSync() {
  if (!currentDevice || !el.localPath.value || isSyncing) return;

  isSyncing = true;
  updateButtons();
  el.btnSync.textContent = 'Sincronizando...';

  const remotePath = currentRemotePath;
  const localDir = el.localPath.value;
  let copied = 0;
  let skipped = 0;
  let renamed = 0;
  let failed = 0;

  try {
    log(`Listando arquivos em ${remotePath}...`, 'info');
    const listResult = await window.api.listFiles(currentDevice.id, remotePath);

    if (!listResult.ok) {
      log(`Erro ao listar arquivos: ${listResult.error}`, 'error');
      return;
    }

    const files = listResult.files.filter(file => !file.isDirectory && !file.isSymlink);
    log(`Encontrados ${files.length} arquivo(s) nesta pasta`, 'info');

    if (!files.length) {
      log('Nenhum arquivo para sincronizar nesta pasta.', 'warning');
      return;
    }

    for (const file of files) {
      log(`Copiando ${file.name}...`);
      const result = await window.api.pullFile({
        deviceId: currentDevice.id,
        remotePath,
        localDir,
        filename: file.name
      });

      if (!result.ok) {
        log(`Erro em ${file.name}: ${result.error}`, 'error');
        failed++;
      } else if (result.action === 'skipped') {
        log(`${file.name}: conteúdo idêntico já existe (${result.filename}).`, 'warning');
        skipped++;
      } else if (result.action === 'copied_renamed') {
        log(`${file.name}: copiado como ${result.filename}.`, 'success');
        renamed++;
        copied++;
      } else {
        log(`${file.name}: copiado.`, 'success');
        copied++;
      }
    }

    log(`Concluído: ${copied} copiado(s), ${renamed} renomeado(s), ${skipped} ignorado(s), ${failed} erro(s).`, 'info');
  } catch (error) {
    log(`Erro durante a sincronização: ${error.message}`, 'error');
  } finally {
    isSyncing = false;
    el.btnSync.textContent = 'Sincronizar pasta atual';
    updateButtons();
  }
}

function navigateUp() {
  if (currentRemotePath === STORAGE_ROOT) return;
  const parent = currentRemotePath.slice(0, currentRemotePath.lastIndexOf('/')) || STORAGE_ROOT;
  navigateAndroid(parent);
}

function openTypedPath() {
  const requestedPath = el.remotePath.value.trim();
  if (requestedPath) navigateAndroid(requestedPath);
}

el.btnRefresh.addEventListener('click', refreshDevices);
el.btnBrowserRefresh.addEventListener('click', () => navigateAndroid(currentRemotePath));
el.btnUp.addEventListener('click', navigateUp);
el.btnOpenPath.addEventListener('click', openTypedPath);
el.btnGoPath.addEventListener('click', openTypedPath);
el.remotePath.addEventListener('keydown', event => {
  if (event.key === 'Enter') openTypedPath();
});
el.btnSelectFolder.addEventListener('click', selectFolder);
el.btnSync.addEventListener('click', startSync);
el.btnClearLog.addEventListener('click', () => { el.log.replaceChildren(); });
el.btnSettings.addEventListener('click', openSettings);
el.btnCloseSettings.addEventListener('click', closeSettings);
el.btnSaveSettings.addEventListener('click', saveSettings);
el.settingsModal.addEventListener('click', event => {
  if (event.target === el.settingsModal) closeSettings();
});

(async function initialize() {
  await loadSettings();
  await refreshDevices();
  setInterval(refreshDevices, 8000);
})();
