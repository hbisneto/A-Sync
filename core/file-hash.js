// core/file-hash.js
// SHA-256 por streaming: arquivos grandes não são carregados em memória.

const fs = require('fs');
const crypto = require('crypto');

function calculateSHA256(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);

    stream.on('data', chunk => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

async function compareFiles(fileA, fileB) {
  const [hashA, hashB] = await Promise.all([
    calculateSHA256(fileA),
    calculateSHA256(fileB)
  ]);

  return { identical: hashA === hashB, hashA, hashB };
}

module.exports = { calculateSHA256, compareFiles };
