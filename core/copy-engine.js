// core/copy-engine.js
// Motor de cópia Android -> computador. Independente de Electron e de DOM.
//
// Garantias:
//  - nunca sobrescreve/trunca/remove arquivos existentes (ver conflict-manager);
//  - integridade por SHA-256 e conferência de tamanho;
//  - preserva a estrutura relativa à raiz selecionada;
//  - não segue links simbólicos (nem na listagem, nem na cópia);
//  - registra caminho original, metadados e histórico de cada operação.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const { calculateSHA256 } = require('./file-hash');
const { getLocalMetadata, buildFileRecord } = require('./file-metadata');
const { resolveConflict, commitExclusive, normalizePolicy } = require('./conflict-manager');

const TEMP_DIR_NAME = '.async_tmp';
const MAX_COMMIT_ATTEMPTS = 5;
const STALE_TEMP_MS = 24 * 60 * 60 * 1000;

/** Converte um caminho remoto no destino local, garantindo que não escape da raiz. */
function toDestinationPath(destinationRoot, relativePath) {
  const segments = relativePath.split('/');

  if (
    !segments.length ||
    segments.some(segment => !segment || segment === '.' || segment === '..' || segment.includes('\0'))
  ) {
    throw new Error(`Caminho relativo inválido: ${relativePath}`);
  }

  if (segments[0] === TEMP_DIR_NAME) {
    throw new Error(`O nome "${TEMP_DIR_NAME}" é reservado pelo A-Sync.`);
  }

  const root = path.resolve(destinationRoot);
  const destination = path.resolve(root, ...segments);

  if (!destination.startsWith(root + path.sep)) {
    throw new Error(`O caminho escapa da pasta de destino: ${relativePath}`);
  }

  return destination;
}

function cleanupStaleTemp(tempDir) {
  try {
    const now = Date.now();
    for (const name of fs.readdirSync(tempDir)) {
      const file = path.join(tempDir, name);
      const stat = fs.lstatSync(file);
      if (stat.isFile() && now - stat.mtimeMs > STALE_TEMP_MS) fs.unlinkSync(file);
    }
  } catch (_) { /* melhor esforço */ }
}

function emptySummary() {
  return { copied: 0, skipped: 0, renamed: 0, failed: 0, symlinksIgnored: 0, cancelled: false };
}

/**
 * Executa uma sincronização.
 *
 * @param {object} deps
 * @param {object} deps.android  cliente de core/android.js
 * @param {object} deps.history  core/operation-history.js
 * @param {object} [deps.index]  core/file-index.js (opcional)
 * @param {object} request
 * @param {string} request.deviceId
 * @param {string} request.sourceRoot       raiz da seleção (caminhos relativos partem daqui)
 * @param {string[]} request.selectedPaths  arquivos e/ou pastas selecionados (caminhos absolutos no Android)
 * @param {string} request.destinationRoot
 * @param {'keep_both'|'skip'|'cancel'} [request.conflictPolicy]
 * @param {object} [hooks]
 * @param {(event:object)=>void} [hooks.onProgress]
 * @param {()=>boolean} [hooks.isCancelled]
 */
async function runSync({ android, history, index }, request, hooks = {}) {
  const { deviceId, sourceRoot, selectedPaths, destinationRoot } = request;
  const policy = normalizePolicy(request.conflictPolicy);
  const onProgress = hooks.onProgress || (() => {});
  const isCancelled = hooks.isCancelled || (() => false);

  if (!path.isAbsolute(destinationRoot)) throw new Error('Pasta de destino inválida.');
  if (!Array.isArray(selectedPaths) || !selectedPaths.length) {
    throw new Error('Nenhum item selecionado para copiar.');
  }

  fs.mkdirSync(destinationRoot, { recursive: true });
  const tempDir = path.join(destinationRoot, TEMP_DIR_NAME);
  fs.mkdirSync(tempDir, { recursive: true });
  cleanupStaleTemp(tempDir);

  const sessionId = crypto.randomUUID();
  const summary = emptySummary();
  const operations = [];
  let aborted = false;

  const base = { sessionId, deviceId };

  // Falha no índice nunca deve invalidar uma cópia já concluída.
  function safeIndex(record, details) {
    if (!index) return;
    try {
      index.recordObservation(record, details);
    } catch (error) {
      onProgress({ type: 'warning', message: `Índice de versões não atualizado: ${error.message}` });
    }
  }

  function finish(op, result) {
    const event = op.complete(result);
    operations.push(event);
    onProgress({ type: 'operation', ...event });
    return event;
  }

  function recordImmediate(details, result) {
    finish(history.begin({ ...base, ...details }), result);
  }

  // ---- 1. Expandir a seleção em uma lista de arquivos regulares ----
  const files = [];
  const seen = new Set();

  function addFile(filePath) {
    if (!seen.has(filePath)) {
      seen.add(filePath);
      files.push(filePath);
    }
  }

  function relativeTo(root, target) {
    const relative = path.posix.relative(root, target);
    if (!relative || relative.startsWith('..') || path.posix.isAbsolute(relative)) {
      throw new Error(`O item está fora da raiz selecionada: ${target}`);
    }
    return relative;
  }

  for (const selected of selectedPaths) {
    if (isCancelled()) break;

    try {
      relativeTo(sourceRoot, selected);
      const meta = await android.statPath(deviceId, selected);

      if (!meta) throw new Error('Item não encontrado no dispositivo.');

      if (meta.isSymlink) {
        summary.symlinksIgnored++;
        recordImmediate(
          { operation: 'skip', sourcePath: selected },
          { status: 'skipped', action: 'skipped_symlink', reason: 'symlink' }
        );
      } else if (meta.isDirectory) {
        const listing = await android.listRegularFilesRecursive(deviceId, selected);
        listing.files.forEach(addFile);

        for (const link of listing.symlinks) {
          summary.symlinksIgnored++;
          recordImmediate(
            { operation: 'skip', sourcePath: link },
            { status: 'skipped', action: 'skipped_symlink', reason: 'symlink' }
          );
        }
      } else if (meta.isRegular) {
        addFile(selected);
      } else {
        recordImmediate(
          { operation: 'skip', sourcePath: selected },
          { status: 'skipped', action: 'skipped_unsupported', reason: meta.type }
        );
        summary.skipped++;
      }
    } catch (error) {
      summary.failed++;
      recordImmediate(
        { operation: 'error', sourcePath: selected },
        { status: 'failed', action: 'failed', error: error.message }
      );
    }
  }

  onProgress({ type: 'plan', total: files.length, symlinksIgnored: summary.symlinksIgnored });

  // ---- 2. Copiar um arquivo por vez ----
  for (const sourcePath of files) {
    if (aborted) break;
    if (isCancelled()) {
      summary.cancelled = true;
      break;
    }

    let relativePath = null;
    let destinationPath = null;
    let tempPath = null;

    const op = history.begin({ ...base, operation: 'copy', sourcePath });

    try {
      relativePath = relativeTo(sourceRoot, sourcePath);
      destinationPath = toDestinationPath(destinationRoot, relativePath);

      onProgress({ type: 'file-start', sourcePath, relativePath });

      // Confirma de novo, imediatamente antes de baixar, que continua sendo arquivo regular.
      const sourceMeta = await android.statPath(deviceId, sourcePath);
      if (!sourceMeta) throw new Error('O arquivo não existe mais no dispositivo.');
      if (sourceMeta.isSymlink) {
        summary.symlinksIgnored++;
        finish(op, { status: 'skipped', operation: 'skip', action: 'skipped_symlink', reason: 'symlink', relativePath });
        continue;
      }
      if (!sourceMeta.isRegular) throw new Error(`Tipo de item não suportado: ${sourceMeta.type}`);

      fs.mkdirSync(path.dirname(destinationPath), { recursive: true });

      // Download para área temporária (nunca direto no destino final).
      tempPath = path.join(tempDir, `${crypto.randomUUID()}.part`);
      await android.pull(deviceId, sourcePath, tempPath);

      const downloaded = fs.lstatSync(tempPath);
      if (!downloaded.isFile()) throw new Error('O download não gerou um arquivo regular.');
      if (downloaded.size !== sourceMeta.size) {
        throw new Error(
          `Tamanho divergente após o download (esperado ${sourceMeta.size}, recebido ${downloaded.size}).`
        );
      }

      // Preserva a data de modificação original (não a data da cópia).
      if (sourceMeta.modifiedAt) {
        const mtime = new Date(sourceMeta.modifiedAt);
        fs.utimesSync(tempPath, mtime, mtime);
      }

      const sha256 = await calculateSHA256(tempPath);

      // Decide e confirma de forma exclusiva; repete se alguém criar o destino no meio.
      let decision = null;
      let committed = null;

      for (let attempt = 0; attempt < MAX_COMMIT_ATTEMPTS; attempt++) {
        decision = await resolveConflict({ destinationPath, newHash: sha256, policy });

        if (decision.action !== 'copy') break;

        committed = commitExclusive(tempPath, decision.destinationPath);
        if (committed.ok) break;
        committed = null; // EEXIST: reavalia
      }

      if (decision.action === 'cancel') {
        aborted = true;
        summary.cancelled = true;
        finish(op, {
          operation: 'conflict', status: 'cancelled', action: 'cancelled',
          reason: decision.reason, relativePath, sha256, destinationPath: decision.matchedPath
        });
        continue;
      }

      if (decision.action === 'skip') {
        summary.skipped++;
        const sameHash = decision.reason === 'same_hash';

        const event = finish(op, {
          operation: sameHash ? 'skip' : 'conflict',
          status: 'skipped',
          action: sameHash ? 'skipped_same_hash' : 'skipped_conflict',
          reason: decision.reason,
          relativePath,
          destinationPath: decision.matchedPath,
          size: sourceMeta.size,
          sha256,
          conflict: decision.conflict
        });

        if (sameHash) {
          // O conteúdo já existe: garante que esta versão conste no índice.
          try {
            safeIndex(
              buildFileRecord({
                deviceId, sourcePath, relativePath, sourceMeta,
                destinationMeta: getLocalMetadata(decision.matchedPath), sha256
              }),
              { destinationPath: decision.matchedPath, seenAt: event.completedAt, operationId: op.operationId }
            );
          } catch (error) {
            onProgress({ type: 'warning', message: `Índice de versões não atualizado: ${error.message}` });
          }
        }
        continue;
      }

      if (!committed) {
        throw new Error('Não foi possível criar o arquivo de destino com segurança (conflitos repetidos).');
      }

      const finalPath = decision.destinationPath;
      const renamed = finalPath !== destinationPath;
      summary.copied++;
      if (renamed) summary.renamed++;

      const destinationMeta = getLocalMetadata(finalPath);
      const record = buildFileRecord({ deviceId, sourcePath, relativePath, sourceMeta, destinationMeta, sha256 });

      const event = finish(op, {
        operation: 'copy',
        status: 'success',
        action: renamed ? 'copied_renamed' : 'copied',
        conflict: decision.conflict,
        relativePath,
        destinationPath: finalPath,
        size: sourceMeta.size,
        sha256,
        source: record.source,
        destination: record.destination
      });

      safeIndex(record, {
        destinationPath: finalPath,
        seenAt: event.completedAt,
        operationId: op.operationId
      });
    } catch (error) {
      summary.failed++;
      finish(op, {
        operation: 'error', status: 'failed', action: 'failed',
        relativePath, destinationPath, error: error.message
      });
    } finally {
      if (tempPath) {
        try { fs.unlinkSync(tempPath); } catch (_) { /* já removido */ }
      }
    }
  }

  return {
    ok: true,
    sessionId,
    summary,
    operations
  };
}

module.exports = { runSync, toDestinationPath, TEMP_DIR_NAME };
