// core/conflict-manager.js
// Regra central: o A-Sync NUNCA sobrescreve, trunca ou remove um arquivo existente.

const fs = require('fs');
const path = require('path');
const { calculateSHA256 } = require('./file-hash');

const POLICIES = ['keep_both', 'skip', 'cancel'];
const MAX_VARIANTS = 1000;

function normalizePolicy(policy) {
  return POLICIES.includes(policy) ? policy : 'keep_both';
}

function lstatOrNull(filePath) {
  try {
    return fs.lstatSync(filePath);
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null;
    throw error;
  }
}

/** arquivo.pdf -> arquivo_copy.pdf -> arquivo_copy_2.pdf ... */
function variantPath(destinationPath, counter) {
  const directory = path.dirname(destinationPath);
  const extension = path.extname(destinationPath);
  const basename = path.basename(destinationPath, extension);
  const suffix = counter === 1 ? '_copy' : `_copy_${counter}`;
  return path.join(directory, `${basename}${suffix}${extension}`);
}

function generateUniquePath(destinationPath) {
  let counter = 1;
  let candidate;

  do {
    candidate = variantPath(destinationPath, counter++);
  } while (lstatOrNull(candidate));

  return candidate;
}

/** Variantes `_copy`, `_copy_N` que já existem no disco para este destino. */
function listExistingVariants(destinationPath) {
  const variants = [];

  for (let counter = 1; counter <= MAX_VARIANTS; counter++) {
    const candidate = variantPath(destinationPath, counter);
    const stat = lstatOrNull(candidate);

    if (!stat) break;
    if (stat.isFile() && !stat.isSymbolicLink()) variants.push(candidate);
  }

  return variants;
}

/**
 * Decide o que fazer com o arquivo baixado (`newHash`) frente ao destino.
 * Não escreve nada em disco.
 *
 * @returns {Promise<{action:'copy'|'skip'|'cancel', destinationPath:string,
 *   conflict:boolean, reason:string|null, matchedPath:string|null,
 *   existingHash?:string}>}
 */
async function resolveConflict({ destinationPath, newHash, policy, hashFile = calculateSHA256 }) {
  const chosenPolicy = normalizePolicy(policy);
  const stat = lstatOrNull(destinationPath);

  if (!stat) {
    return { action: 'copy', destinationPath, conflict: false, reason: null, matchedPath: null };
  }

  // Link simbólico ou diretório ocupando o nome: nunca é seguido nem tocado.
  const isRegularFile = stat.isFile() && !stat.isSymbolicLink();
  let existingHash = null;

  if (isRegularFile) {
    existingHash = await hashFile(destinationPath);

    if (existingHash === newHash) {
      return {
        action: 'skip',
        destinationPath,
        conflict: false,
        reason: 'same_hash',
        matchedPath: destinationPath,
        existingHash
      };
    }
  }

  // Conflito real: nome ocupado por conteúdo diferente (ou por não-arquivo).
  if (chosenPolicy === 'skip') {
    return { action: 'skip', destinationPath, conflict: true, reason: 'conflict_skipped', matchedPath: destinationPath, existingHash };
  }

  if (chosenPolicy === 'cancel') {
    return { action: 'cancel', destinationPath, conflict: true, reason: 'conflict_cancelled', matchedPath: destinationPath, existingHash };
  }

  // keep_both: se uma cópia anterior já tem exatamente este conteúdo, não duplica.
  for (const variant of listExistingVariants(destinationPath)) {
    if (await hashFile(variant) === newHash) {
      return { action: 'skip', destinationPath: variant, conflict: true, reason: 'same_hash', matchedPath: variant, existingHash };
    }
  }

  return {
    action: 'copy',
    destinationPath: generateUniquePath(destinationPath),
    conflict: true,
    reason: 'renamed',
    matchedPath: destinationPath,
    existingHash
  };
}

/**
 * Coloca o arquivo temporário no destino de forma EXCLUSIVA.
 * 1) hard link (atômico, falha com EEXIST se o destino existir);
 * 2) se o sistema de arquivos não permitir link, copyFile com COPYFILE_EXCL.
 * Nunca substitui um destino existente, mesmo numa condição de corrida.
 *
 * @returns {{ ok: true, method: 'link'|'copy' } | { ok: false, reason: 'EEXIST' }}
 */
function commitExclusive(temporaryPath, destinationPath) {
  try {
    fs.linkSync(temporaryPath, destinationPath);
    return { ok: true, method: 'link' };
  } catch (error) {
    if (error.code === 'EEXIST') return { ok: false, reason: 'EEXIST' };
    // EXDEV, EPERM, ENOTSUP...: o volume não aceita hard links.
  }

  try {
    fs.copyFileSync(temporaryPath, destinationPath, fs.constants.COPYFILE_EXCL);
    return { ok: true, method: 'copy' };
  } catch (error) {
    if (error.code === 'EEXIST') return { ok: false, reason: 'EEXIST' };
    throw error;
  }
}

module.exports = {
  POLICIES,
  normalizePolicy,
  generateUniquePath,
  listExistingVariants,
  resolveConflict,
  commitExclusive
};
