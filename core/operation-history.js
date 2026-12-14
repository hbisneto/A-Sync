// core/operation-history.js
// Histórico persistente em JSON Lines: uma linha por evento, somente anexando.
// Cada operação grava um evento "started" e, depois, um evento final
// (phase "completed"). Um "started" sem "completed" indica operação interrompida.
//
// Histórico de OPERAÇÕES != histórico de VERSÕES (ver file-index.js).

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const SCHEMA_VERSION = 1;

function createOperationHistory(filePath) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });

  function append(event) {
    const line = JSON.stringify({ schemaVersion: SCHEMA_VERSION, ...event });
    fs.appendFileSync(filePath, `${line}\n`, 'utf8');
  }

  /** Inicia uma operação e devolve o handle para concluí-la. */
  function begin(details) {
    const operationId = crypto.randomUUID();
    const startedAt = new Date().toISOString();

    append({ operationId, phase: 'started', status: 'started', startedAt, ...details });

    return {
      operationId,
      startedAt,
      complete(result) {
        const completedAt = new Date().toISOString();
        const event = {
          operationId,
          phase: 'completed',
          startedAt,
          completedAt,
          ...details,
          ...result
        };
        append(event);
        return event;
      }
    };
  }

  /** Lê os eventos mais recentes (mais novo primeiro). */
  function read({ limit = 200 } = {}) {
    if (!fs.existsSync(filePath)) return [];

    const events = [];
    for (const line of fs.readFileSync(filePath, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try { events.push(JSON.parse(line)); } catch (_) { /* linha truncada */ }
    }

    return events.slice(-limit).reverse();
  }

  return { filePath, begin, read };
}

module.exports = { createOperationHistory, SCHEMA_VERSION };
