const $ = (sel) => document.querySelector(sel);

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
  btnClearLog: $('#btn-clear-log'),
  btnSettings: $('#btn-settings'),
  btnCloseSettings: $('#btn-close-settings'),
  btnSaveSettings: $('#btn-save-settings'),
  settingsModal: $('#settings-modal'),
  settingAutoSync: $('#setting-auto-sync'),
  autoSyncHint: $('#auto-sync-hint'),
  fieldRemotePath: $('#field-remote-path'),
  log: $('#log')
};

let currentDevice = null;
let isSyncing = false;
let settings = {
  autoSyncAll: false,
  defaultRemotePath: '/sdcard/DCIM/Camera'
};

function log(msg, type = '') {
  const entry = document.createElement('div');
  entry.className = `entry ${type}`;
  const time = new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  entry.textContent = `[${time}] ${msg}`;
  el.log.appendChild(entry);
  el.log.scrollTop = el.log.scrollHeight;
}

function updateSyncButton() {
  el.btnSync.disabled = !currentDevice || !el.localPath.value || isSyncing;
}

function applySettingsToUI() {
  if (settings.autoSyncAll) {
    el.remotePath.value = '/sdcard';
    el.remotePath.disabled = true;
    el.autoSyncHint.classList.remove('hidden');
  } else {
    el.remotePath.value = settings.defaultRemotePath || '/sdcard/DCIM/Camera';
    el.remotePath.disabled = false;
    el.autoSyncHint.classList.add('hidden');
  }
}

async function loadSettings() {
  settings = await window.api.getSettings();
  el.settingAutoSync.checked = !!settings.autoSyncAll;
  applySettingsToUI();
}

function openSettings() {
  el.settingAutoSync.checked = !!settings.autoSyncAll;
  el.settingsModal.classList.remove('hidden');
}

function closeSettings() {
  el.settingsModal.classList.add('hidden');
}

async function saveSettings() {
  const next = await window.api.setSettings({
    autoSyncAll: el.settingAutoSync.checked
  });
  settings = next;
  applySettingsToUI();
  closeSettings();
  log(
    settings.autoSyncAll
      ? 'Modo automático ativado: sincronizará todo o /sdcard'
      : 'Modo seletivo ativado: você escolhe a pasta',
    'info'
  );
}

async function refreshDevices() {
  el.btnRefresh.disabled = true;
  log('Procurando dispositivos...', 'info');

  const result = await window.api.getDevices();

  if (!result.ok) {
    log(`Erro ao listar dispositivos: ${result.error}`, 'error');
    currentDevice = null;
    el.deviceEmpty.classList.remove('hidden');
    el.deviceInfo.classList.add('hidden');
    updateSyncButton();
    el.btnRefresh.disabled = false;
    return;
  }

  if (result.devices.length === 0) {
    log('Nenhum dispositivo encontrado', 'warning');
    currentDevice = null;
    el.deviceEmpty.classList.remove('hidden');
    el.deviceInfo.classList.add('hidden');
  } else {
    currentDevice = result.devices[0];
    const d = currentDevice;

    el.deviceEmpty.classList.add('hidden');
    el.deviceInfo.classList.remove('hidden');

    el.deviceIcon.textContent = d.isTablet ? '📟' : '📱';
    el.deviceName.textContent = d.brand ? `${d.brand} ${d.model}` : d.model;
    el.deviceMeta.textContent = `Android ${d.androidVersion} · ${d.id}`;

    log(`Dispositivo conectado: ${el.deviceName.textContent}`, 'success');
  }

  updateSyncButton();
  el.btnRefresh.disabled = false;
}

async function selectFolder() {
  const folder = await window.api.selectFolder();
  if (folder) {
    el.localPath.value = folder;
    log(`Pasta de destino: ${folder}`, 'info');
    updateSyncButton();
  }
}

async function startSync() {
  if (!currentDevice || !el.localPath.value || isSyncing) return;

  isSyncing = true;
  updateSyncButton();
  el.btnSync.textContent = 'Sincronizando...';

  const remotePath = settings.autoSyncAll
    ? '/sdcard'
    : (el.remotePath.value.trim() || '/sdcard/DCIM/Camera');

  const localDir = el.localPath.value;

  log(`Listando arquivos em ${remotePath}...`, 'info');

  const listResult = await window.api.listFiles(currentDevice.id, remotePath);

  if (!listResult.ok) {
    log(`Erro ao listar arquivos: ${listResult.error}`, 'error');
    isSyncing = false;
    el.btnSync.textContent = 'Sincronizar';
    updateSyncButton();
    return;
  }

  // Por enquanto só arquivos da pasta atual (não recursivo)
  const files = listResult.files.filter(f => !f.isDirectory);
  log(`Encontrados ${files.length} arquivo(s) nesta pasta`, 'info');

  if (files.length === 0) {
    log('Nenhum arquivo para sincronizar nesta pasta', 'warning');
    if (settings.autoSyncAll) {
      log('Nota: modo automático ainda não percorre subpastas (próxima melhoria)', 'warning');
    }
    isSyncing = false;
    el.btnSync.textContent = 'Sincronizar';
    updateSyncButton();
    return;
  }

  let copied = 0;
  let skipped = 0;
  let renamed = 0;
  let failed = 0;

  for (const file of files) {
    log(`→ ${file.name}...`);

    const result = await window.api.pullFile({
      deviceId: currentDevice.id,
      remotePath,
      localDir,
      filename: file.name
    });

    if (!result.ok) {
      log(`  Erro: ${result.error}`, 'error');
      failed++;
      continue;
    }

    if (result.action === 'skipped') {
      log(`  Já existe (mesmo hash) → pulado`, 'warning');
      skipped++;
    } else if (result.action === 'copied_renamed') {
      log(`  Copiado como ${result.filename}`, 'success');
      renamed++;
      copied++;
    } else {
      log(`  Copiado`, 'success');
      copied++;
    }
  }

  log(`Concluído: ${copied} copiados (${renamed} renomeados), ${skipped} pulados, ${failed} erros`, 'info');

  isSyncing = false;
  el.btnSync.textContent = 'Sincronizar';
  updateSyncButton();
}

// Event listeners
el.btnRefresh.addEventListener('click', refreshDevices);
el.btnSelectFolder.addEventListener('click', selectFolder);
el.btnSync.addEventListener('click', startSync);
el.btnClearLog.addEventListener('click', () => { el.log.innerHTML = ''; });
el.btnSettings.addEventListener('click', openSettings);
el.btnCloseSettings.addEventListener('click', closeSettings);
el.btnSaveSettings.addEventListener('click', saveSettings);

el.settingsModal.addEventListener('click', (e) => {
  if (e.target === el.settingsModal) closeSettings();
});

// Inicializa
loadSettings().then(() => {
  refreshDevices();
});

setInterval(refreshDevices, 8000);
