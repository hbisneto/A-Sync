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
  settingConflictPolicy: $('#setting-conflict-policy'),
  syncInfo: $('#sync-info'),
  progress: $('#sync-progress'),
  progressTrack: $('#progress-track'),
  progressFill: $('#progress-fill'),
  progressLabel: $('#progress-label'),
  progressPercent: $('#progress-percent'),
  progressFile: $('#progress-file'),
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
let settings = { openStorageOnConnect: true, conflictPolicy: 'keep_both' };
const selectedNames = new Set();
let unsubscribeProgress = null;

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
  selectedNames.clear();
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

function formatDate(iso) {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
}

function updateSyncLabel() {
  if (isSyncing) return;
  const count = selectedNames.size;
  el.btnSync.textContent = count
    ? `Sincronizar ${count} item(ns) selecionado(s)`
    : 'Sincronizar arquivos da pasta atual';
  el.syncInfo.textContent = count
    ? 'Pastas selecionadas são copiadas com todas as subpastas, preservando a estrutura. Links simbólicos são ignorados.'
    : 'Sem seleção, são copiados os arquivos desta pasta (sem subpastas). Marque itens para copiar pastas inteiras. Nenhum arquivo existente é sobrescrito.';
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
  selectedNames.clear();
  updateSyncLabel();

  if (!files.length) {
    setEmptyBrowser('Esta pasta está vazia.');
    return;
  }

  for (const file of files) {
    const row = document.createElement('div');
    row.className = `file-row${file.isDirectory ? ' directory' : ''}${file.isSymlink ? ' disabled' : ''}`;

    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.className = 'file-select';
    checkbox.disabled = file.isSymlink;
    checkbox.title = file.isSymlink ? 'Links simbólicos são ignorados' : 'Selecionar para sincronizar';
    checkbox.addEventListener('click', event => event.stopPropagation());
    checkbox.addEventListener('change', () => {
      if (checkbox.checked) selectedNames.add(file.name);
      else selectedNames.delete(file.name);
      updateSyncLabel();
    });

    const icon = document.createElement('span');
    icon.className = 'file-icon';
    icon.textContent = file.isDirectory ? '📁' : file.isSymlink ? '↗' : '📄';

    const name = document.createElement('span');
    name.className = 'file-name';
    name.textContent = file.name;
    name.title = file.name;

    const date = document.createElement('span');
    date.className = 'file-date';
    date.textContent = formatDate(file.date);

    const size = document.createElement('span');
    size.className = 'file-size';
    size.textContent = file.isDirectory ? 'Pasta' : formatSize(file.size);

    row.append(checkbox, icon, name, date, size);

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
    el.settingConflictPolicy.value = settings.conflictPolicy || 'keep_both';
  } catch (error) {
    log(`Não foi possível carregar configurações: ${error.message}`, 'warning');
  }
}

function openSettings() {
  el.settingOpenStorage.checked = settings.openStorageOnConnect !== false;
  el.settingConflictPolicy.value = settings.conflictPolicy || 'keep_both';
  el.settingsModal.classList.remove('hidden');
}

function closeSettings() {
  el.settingsModal.classList.add('hidden');
}

async function saveSettings() {
  try {
    settings = await window.api.setSettings({
      openStorageOnConnect: el.settingOpenStorage.checked,
      conflictPolicy: el.settingConflictPolicy.value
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

// ---- Barra de progresso ----
const progressState = { total: 0, processed: 0, planned: false };

function renderProgress() {
  const { total, processed, planned } = progressState;

  if (!planned) {
    el.progressTrack.classList.add('indeterminate');
    el.progressTrack.removeAttribute('aria-valuenow');
    el.progressFill.style.width = '';
    el.progressLabel.textContent = 'Preparando a lista de arquivos...';
    el.progressPercent.textContent = '';
    return;
  }

  el.progressTrack.classList.remove('indeterminate');

  const percent = total ? Math.min(100, Math.round((processed / total) * 100)) : 100;
  el.progressFill.style.width = `${percent}%`;
  el.progressTrack.setAttribute('aria-valuenow', String(percent));
  el.progressLabel.textContent = `${processed} de ${total} arquivo(s)`;
  el.progressPercent.textContent = `${percent}%`;
}

function startProgress() {
  progressState.total = 0;
  progressState.processed = 0;
  progressState.planned = false;
  el.progressFill.classList.remove('done', 'warning');
  el.progressFile.textContent = '';
  el.progress.classList.remove('hidden');
  renderProgress();
}

function finishProgress({ cancelled = false, failed = 0 } = {}) {
  if (!progressState.planned) {
    el.progress.classList.add('hidden');
    return;
  }

  if (!cancelled) progressState.processed = progressState.total;
  renderProgress();
  el.progressFile.textContent = '';
  el.progressLabel.textContent = cancelled
    ? `Interrompido: ${progressState.processed} de ${progressState.total} arquivo(s)`
    : `Concluído: ${progressState.total} arquivo(s)`;
  el.progressFill.classList.add(cancelled || failed ? 'warning' : 'done');
}

function describeOperation(op) {
  const target = op.relativePath || op.sourcePath;

  switch (op.action) {
    case 'copied':
      return [`${target}: copiado.`, 'success'];
    case 'copied_renamed':
      return [`${target}: já existia com conteúdo diferente; salvo como ${op.destinationPath}.`, 'success'];
    case 'skipped_same_hash':
      return [`${target}: conteúdo idêntico já existe no destino.`, 'warning'];
    case 'skipped_conflict':
      return [`${target}: conflito ignorado (original preservado).`, 'warning'];
    case 'skipped_symlink':
      return [`${target}: link simbólico ignorado.`, 'warning'];
    case 'cancelled':
      return [`${target}: conflito encontrado; operação cancelada.`, 'warning'];
    case 'failed':
      return [`${target}: erro — ${op.error}`, 'error'];
    default:
      return [`${target}: ${op.action || op.status}`, 'info'];
  }
}

async function startSync() {
  if (!currentDevice || !el.localPath.value || isSyncing) return;

  const sourceRoot = currentRemotePath;
  const names = [...selectedNames];
  let selectedPaths = names.map(name => joinRemotePath(sourceRoot, name));

  isSyncing = true;
  updateButtons();
  el.btnSync.textContent = 'Sincronizando...';
  startProgress();

  unsubscribeProgress = window.api.onSyncProgress(progress => {
    if (progress.type === 'plan') {
      progressState.total = progress.total;
      progressState.processed = 0;
      progressState.planned = true;
      renderProgress();
      log(`${progress.total} arquivo(s) para processar.`, 'info');
    } else if (progress.type === 'file-start') {
      el.progressFile.textContent = progress.relativePath || progress.sourcePath;
    } else if (progress.type === 'operation') {
      const [message, type] = describeOperation(progress);
      log(message, type);

      // Eventos anteriores ao plano (links ignorados na listagem) não contam como arquivos do total.
      if (progressState.planned) {
        progressState.processed = Math.min(progressState.total, progressState.processed + 1);
        renderProgress();
      }
    } else if (progress.type === 'warning') {
      log(progress.message, 'warning');
    }
  });

  try {
    if (!selectedPaths.length) {
      // Sem seleção: arquivos regulares da pasta atual (comportamento anterior).
      log(`Listando arquivos em ${sourceRoot}...`, 'info');
      const listResult = await window.api.listFiles(currentDevice.id, sourceRoot);

      if (!listResult.ok) {
        log(`Erro ao listar arquivos: ${listResult.error}`, 'error');
        return;
      }

      selectedPaths = listResult.files
        .filter(file => !file.isDirectory && !file.isSymlink)
        .map(file => joinRemotePath(sourceRoot, file.name));

      if (!selectedPaths.length) {
        log('Nenhum arquivo para sincronizar nesta pasta.', 'warning');
        return;
      }
    }

    const result = await window.api.startSync({
      deviceId: currentDevice.id,
      sourceRoot,
      selectedPaths,
      destinationRoot: el.localPath.value,
      conflictPolicy: settings.conflictPolicy
    });

    if (!result.ok) {
      log(`Erro durante a sincronização: ${result.error}`, 'error');
      el.progress.classList.add('hidden');
      return;
    }

    const s = result.summary;
    finishProgress({ cancelled: s.cancelled, failed: s.failed });
    log(
      `${s.cancelled ? 'Interrompido' : 'Concluído'}: ${s.copied} copiado(s) ` +
      `(${s.renamed} renomeado(s)), ${s.skipped} ignorado(s), ` +
      `${s.symlinksIgnored} link(s) simbólico(s) ignorado(s), ${s.failed} erro(s).`,
      s.failed ? 'warning' : 'info'
    );
  } catch (error) {
    log(`Erro durante a sincronização: ${error.message}`, 'error');
  } finally {
    if (unsubscribeProgress) unsubscribeProgress();
    unsubscribeProgress = null;
    if (!progressState.planned) el.progress.classList.add('hidden');
    isSyncing = false;
    updateSyncLabel();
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
  updateSyncLabel();
  await loadSettings();
  await refreshDevices();
  setInterval(refreshDevices, 8000);
})();
