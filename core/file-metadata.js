// core/file-metadata.js
// Coleta e padronização de metadados (Android e computador).

const fs = require('fs');

function secondsToIso(value) {
  const seconds = Number(value);
  // 0 / negativo / NaN: o sistema não informou a data.
  if (!Number.isFinite(seconds) || seconds <= 0) return null;
  return new Date(seconds * 1000).toISOString();
}

function msToIso(value) {
  return Number.isFinite(value) && value > 0 ? new Date(value).toISOString() : null;
}

/**
 * Interpreta uma linha de `stat -c '%F|%s|%W|%Y|%X|%n'`.
 * O caminho vem por último para poder conter o caractere "|".
 */
function parseAndroidStat(line) {
  const parts = String(line).split('|');
  if (parts.length < 6) return null;

  const [kind, size, birth, modified, accessed] = parts;
  const filePath = parts.slice(5).join('|');
  const type = kind.trim().toLowerCase();

  const isSymlink = type.includes('symbolic');
  const isDirectory = type.includes('directory');
  const isRegular = type.includes('regular');

  return {
    path: filePath,
    type,
    isRegular,
    isDirectory,
    isSymlink,
    size: Number.isFinite(Number(size)) ? Number(size) : 0,
    createdAt: secondsToIso(birth),
    modifiedAt: secondsToIso(modified),
    accessedAt: secondsToIso(accessed)
  };
}

/** Metadados de um arquivo local, sem seguir links simbólicos. */
function getLocalMetadata(filePath) {
  const stat = fs.lstatSync(filePath);

  return {
    path: filePath,
    size: stat.size,
    createdAt: msToIso(stat.birthtimeMs),
    modifiedAt: msToIso(stat.mtimeMs),
    accessedAt: msToIso(stat.atimeMs)
  };
}

/**
 * Registro padronizado de um arquivo copiado: é a base de identidade
 * (sourcePath + deviceId) e de conteúdo (sha256) para futuros snapshots.
 */
function buildFileRecord({ deviceId, sourcePath, relativePath, sourceMeta, destinationMeta, sha256 }) {
  return {
    deviceId,
    sourcePath,
    relativePath,
    source: {
      path: sourcePath,
      size: sourceMeta.size,
      createdAt: sourceMeta.createdAt,
      modifiedAt: sourceMeta.modifiedAt,
      accessedAt: sourceMeta.accessedAt
    },
    destination: destinationMeta
      ? {
          path: destinationMeta.path,
          size: destinationMeta.size,
          modifiedAt: destinationMeta.modifiedAt
        }
      : null,
    integrity: { algorithm: 'SHA-256', hash: sha256 }
  };
}

module.exports = {
  parseAndroidStat,
  getLocalMetadata,
  buildFileRecord,
  secondsToIso
};
