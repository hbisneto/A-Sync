// core/file-index.js
// Índice de identidade e versões — a base para o futuro sistema de snapshots.
//
//  - Identidade de um arquivo = deviceId + sourcePath (caminho original).
//  - Uma "versão" = um conteúdo distinto (SHA-256) visto para essa identidade.
//    Copiar o mesmo conteúdo de novo NÃO cria versão nova.
//
// Nenhum conteúdo é armazenado aqui (isso será o snapshots/objects no futuro);
// apenas metadados.

const fs = require('fs');
const path = require('path');

const INDEX_VERSION = 1;

function createFileIndex(filePath) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });

  function load() {
    try {
      const data = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      if (data && typeof data === 'object' && data.files) return data;
    } catch (_) { /* ausente ou corrompido: recomeça */ }
    return { indexVersion: INDEX_VERSION, files: {} };
  }

  function save(data) {
    const temporary = `${filePath}.tmp`;
    fs.writeFileSync(temporary, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(temporary, filePath); // gravação atômica do índice
  }

  /** Registra que `record.integrity.hash` foi observado para esta identidade. */
  function recordObservation(record, { destinationPath, seenAt, operationId }) {
    const data = load();
    const key = `${record.deviceId}:${record.sourcePath}`;
    const hash = record.integrity.hash;

    const entry = data.files[key] || {
      deviceId: record.deviceId,
      sourcePath: record.sourcePath,
      relativePath: record.relativePath,
      firstSeenAt: seenAt,
      versions: []
    };

    entry.relativePath = record.relativePath;
    entry.lastSeenAt = seenAt;

    let version = entry.versions.find(item => item.sha256 === hash);
    const isNewVersion = !version;

    if (!version) {
      version = {
        sha256: hash,
        size: record.source.size,
        sourceModifiedAt: record.source.modifiedAt,
        firstSeenAt: seenAt,
        destinationPaths: [],
        operationIds: []
      };
      entry.versions.push(version);
    }

    version.lastSeenAt = seenAt;
    if (destinationPath && !version.destinationPaths.includes(destinationPath)) {
      version.destinationPaths.push(destinationPath);
    }
    if (operationId && !version.operationIds.includes(operationId)) {
      version.operationIds.push(operationId);
    }

    entry.currentSha256 = hash;
    data.files[key] = entry;
    save(data);

    return { key, isNewVersion };
  }

  return { filePath, load, recordObservation };
}

module.exports = { createFileIndex, INDEX_VERSION };
