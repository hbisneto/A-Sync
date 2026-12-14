// core/android.js
// Comunicação com o Android via ADB. Não depende do Electron: o executor
// de ADB (`run`) é injetado por quem usa este módulo.

const path = require('path');
const { parseAndroidStat } = require('./file-metadata');

const ANDROID_STORAGE_ROOT = '/storage/emulated/0';
const ANDROID_STORAGE_ALIASES = ['/sdcard', '/storage/self/primary'];

/**
 * Valida e normaliza um caminho do armazenamento interno.
 * `/sdcard` e `/storage/self/primary` são links simbólicos no Android;
 * são convertidos para o caminho real para que `find` e `stat` nunca
 * precisem seguir um link na raiz da operação.
 */
function normalizeAndroidPath(remotePath) {
  if (typeof remotePath !== 'string' || !remotePath.trim()) {
    throw new Error('Caminho Android inválido.');
  }

  const input = remotePath.trim().replace(/\\/g, '/');

  if (input.includes('\0') || input.includes('\n') || input.includes('\r')) {
    throw new Error('O caminho contém caracteres inválidos.');
  }

  if (input.split('/').includes('..')) {
    throw new Error('Não é permitido navegar para fora do armazenamento interno.');
  }

  let normalized = path.posix.normalize(
    input.startsWith('/') ? input : `${ANDROID_STORAGE_ROOT}/${input}`
  );

  for (const alias of ANDROID_STORAGE_ALIASES) {
    if (normalized === alias || normalized.startsWith(`${alias}/`)) {
      normalized = ANDROID_STORAGE_ROOT + normalized.slice(alias.length);
      break;
    }
  }

  if (normalized.length > 1) normalized = normalized.replace(/\/+$/, '');

  const allowed =
    normalized === ANDROID_STORAGE_ROOT ||
    normalized.startsWith(`${ANDROID_STORAGE_ROOT}/`);

  if (!allowed) {
    throw new Error(
      'Por segurança, o A-Sync permite navegar somente pelo armazenamento interno.'
    );
  }

  return normalized;
}

function shellQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

function assertDeviceId(deviceId) {
  if (typeof deviceId !== 'string' || !deviceId.trim()) {
    throw new Error('Dispositivo Android não informado.');
  }
}

/**
 * @param {{ run: (args: string[], options?: { timeout?: number }) => Promise<string> }} deps
 */
function createAndroidClient({ run }) {
  const shell = (deviceId, command, options) =>
    run(['-s', deviceId, 'shell', command], options);

  /**
   * Metadados de um item SEM seguir links simbólicos (stat sem -L).
   * Retorna null se o item não existir mais.
   */
  async function statPath(deviceId, remotePath) {
    assertDeviceId(deviceId);
    const safePath = normalizeAndroidPath(remotePath);

    const output = await shell(
      deviceId,
      `stat -c '%F|%s|%W|%Y|%X|%n' ${shellQuote(safePath)} 2>/dev/null; true`
    );

    const line = output.split(/\r?\n/).find(item => item.trim());
    if (!line) return null;

    return parseAndroidStat(line);
  }

  /** Lista um diretório (um nível) com tipo, tamanho e data de modificação. */
  async function listDirectory(deviceId, remoteDir) {
    assertDeviceId(deviceId);
    const safeDir = normalizeAndroidPath(remoteDir);

    const output = await shell(
      deviceId,
      `[ -d ${shellQuote(safeDir + '/')} ] || { echo __ASYNC_NOT_A_DIRECTORY__; exit 0; }; ` +
      `find ${shellQuote(safeDir + '/')} -mindepth 1 -maxdepth 1 ` +
      `-exec stat -c '%F|%s|%W|%Y|%X|%n' {} + 2>/dev/null; true`
    );

    if (output.includes('__ASYNC_NOT_A_DIRECTORY__')) {
      throw new Error('O caminho informado não é uma pasta acessível.');
    }

    const entries = [];

    for (const line of output.split(/\r?\n/)) {
      if (!line.trim()) continue;

      const meta = parseAndroidStat(line);
      if (!meta) continue;

      const name = path.posix.basename(meta.path);
      if (!name || name === '.' || name === '..') continue;

      entries.push({
        name,
        isDirectory: meta.isDirectory,
        isSymlink: meta.isSymlink,
        size: meta.isRegular ? meta.size : 0,
        date: meta.modifiedAt || ''
      });
    }

    entries.sort((a, b) => {
      if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
      return a.name.localeCompare(b.name, 'pt-BR', { numeric: true, sensitivity: 'base' });
    });

    return { path: safeDir, entries };
  }

  /**
   * Lista recursivamente os arquivos regulares abaixo de `remoteDir`.
   * `find` sem -L nunca desce em links simbólicos; os links encontrados
   * são devolvidos separadamente para serem ignorados e registrados.
   */
  async function listRegularFilesRecursive(deviceId, remoteDir) {
    assertDeviceId(deviceId);
    const safeDir = normalizeAndroidPath(remoteDir);

    const root = await statPath(deviceId, safeDir);
    if (!root) throw new Error(`Pasta não encontrada: ${safeDir}`);
    if (root.isSymlink) throw new Error(`Link simbólico ignorado: ${safeDir}`);
    if (!root.isDirectory) throw new Error(`Não é uma pasta: ${safeDir}`);

    const quoted = shellQuote(safeDir + '/');

    const [filesOut, linksOut] = await Promise.all([
      shell(deviceId, `find ${quoted} -type f 2>/dev/null; true`, { timeout: 120000 }),
      shell(deviceId, `find ${quoted} -type l 2>/dev/null; true`, { timeout: 120000 })
    ]);

    const parse = output =>
      output
        .split(/\r?\n/)
        .filter(Boolean)
        .map(item => path.posix.normalize(item))
        .filter(item => item.startsWith(`${safeDir}/`));

    return {
      files: parse(filesOut).sort(),
      symlinks: parse(linksOut).sort()
    };
  }

  /** Baixa um arquivo. Sem timeout: arquivos grandes podem demorar. */
  async function pull(deviceId, remoteFile, localPath) {
    assertDeviceId(deviceId);
    const safeFile = normalizeAndroidPath(remoteFile);
    await run(['-s', deviceId, 'pull', safeFile, localPath], { timeout: 0 });
  }

  return { statPath, listDirectory, listRegularFilesRecursive, pull };
}

module.exports = {
  ANDROID_STORAGE_ROOT,
  normalizeAndroidPath,
  shellQuote,
  createAndroidClient
};
