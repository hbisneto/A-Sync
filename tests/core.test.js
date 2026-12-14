// Testes do core (sem Electron, sem dispositivo): `npm test`
// Usa um cliente Android falso apoiado em uma pasta local.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { runSync } = require('../core/copy-engine');
const { createOperationHistory } = require('../core/operation-history');
const { createFileIndex } = require('../core/file-index');
const { generateUniquePath, commitExclusive } = require('../core/conflict-manager');
const { calculateSHA256 } = require('../core/file-hash');
const { normalizeAndroidPath } = require('../core/android');
const { parseAndroidStat } = require('../core/file-metadata');

const ROOT = '/storage/emulated/0';

function tmp(name) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `async-${name}-`));
}

/** Android falso: `phone` é uma pasta local que representa /storage/emulated/0. */
function fakeAndroid(phone) {
  const local = remote => path.join(phone, remote.slice(ROOT.length));

  const toMeta = (remote, stat) => ({
    path: remote,
    type: stat.isSymbolicLink() ? 'symbolic link' : stat.isDirectory() ? 'directory' : 'regular file',
    isSymlink: stat.isSymbolicLink(),
    isDirectory: stat.isDirectory(),
    isRegular: stat.isFile(),
    size: stat.size,
    createdAt: null,
    modifiedAt: stat.mtime.toISOString(),
    accessedAt: null
  });

  function walk(dir, out) {
    for (const name of fs.readdirSync(local(dir))) {
      const remote = `${dir}/${name}`;
      const stat = fs.lstatSync(local(remote));
      if (stat.isSymbolicLink()) out.symlinks.push(remote);
      else if (stat.isDirectory()) walk(remote, out);
      else if (stat.isFile()) out.files.push(remote);
    }
  }

  return {
    pulls: 0,
    async statPath(_, remote) {
      try { return toMeta(remote, fs.lstatSync(local(remote))); } catch { return null; }
    },
    async listRegularFilesRecursive(_, dir) {
      const out = { files: [], symlinks: [] };
      walk(dir, out);
      return out;
    },
    async pull(_, remote, dest) {
      this.pulls++;
      fs.copyFileSync(local(remote), dest);
    }
  };
}

function setup() {
  const phone = tmp('phone');
  const dest = tmp('dest');
  const data = tmp('data');
  const android = fakeAndroid(phone);
  const history = createOperationHistory(path.join(data, 'history', 'operations.jsonl'));
  const index = createFileIndex(path.join(data, 'metadata', 'files.json'));

  const put = (rel, content) => {
    const file = path.join(phone, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  };

  const sync = (selected, extra = {}) =>
    runSync(
      { android, history, index },
      {
        deviceId: 'DEV1',
        sourceRoot: `${ROOT}/Documents`,
        selectedPaths: selected.map(item => `${ROOT}/Documents/${item}`),
        destinationRoot: dest,
        ...extra
      }
    );

  return { phone, dest, android, history, index, put, sync };
}

test('copia preservando a estrutura de diretórios', async () => {
  const t = setup();
  t.put('Documents/contratos/a.pdf', 'A');
  t.put('Documents/contratos/b.pdf', 'B');
  t.put('Documents/projetos/p.pdf', 'P');

  const result = await t.sync(['contratos', 'projetos']);

  assert.equal(result.summary.copied, 3);
  assert.equal(fs.readFileSync(path.join(t.dest, 'contratos/a.pdf'), 'utf8'), 'A');
  assert.equal(fs.readFileSync(path.join(t.dest, 'projetos/p.pdf'), 'utf8'), 'P');
});

test('mesmo conteúdo, mesmo caminho: ignora (SHA-256)', async () => {
  const t = setup();
  t.put('Documents/x.txt', 'igual');
  await t.sync(['x.txt']);
  const second = await t.sync(['x.txt']);

  assert.equal(second.summary.skipped, 1);
  assert.equal(second.summary.copied, 0);
  assert.equal(second.operations[0].action, 'skipped_same_hash');
});

test('mesmo conteúdo em outra pasta NÃO é descartado', async () => {
  const t = setup();
  t.put('Documents/a/x.txt', 'igual');
  t.put('Documents/b/x.txt', 'igual');
  const result = await t.sync(['a', 'b']);

  assert.equal(result.summary.copied, 2);
  assert.ok(fs.existsSync(path.join(t.dest, 'a/x.txt')));
  assert.ok(fs.existsSync(path.join(t.dest, 'b/x.txt')));
});

test('conteúdo diferente: preserva o original e cria _copy, _copy_2', async () => {
  const t = setup();
  t.put('Documents/x.txt', 'v1');
  await t.sync(['x.txt']);

  t.put('Documents/x.txt', 'v2 maior');
  const r2 = await t.sync(['x.txt']);
  assert.equal(r2.operations[0].action, 'copied_renamed');

  t.put('Documents/x.txt', 'v3 ainda maior');
  await t.sync(['x.txt']);

  assert.equal(fs.readFileSync(path.join(t.dest, 'x.txt'), 'utf8'), 'v1');
  assert.equal(fs.readFileSync(path.join(t.dest, 'x_copy.txt'), 'utf8'), 'v2 maior');
  assert.equal(fs.readFileSync(path.join(t.dest, 'x_copy_2.txt'), 'utf8'), 'v3 ainda maior');
});

test('re-sincronizar uma versão já guardada como _copy não duplica', async () => {
  const t = setup();
  t.put('Documents/x.txt', 'v1');
  await t.sync(['x.txt']);
  t.put('Documents/x.txt', 'v2 diferente');
  await t.sync(['x.txt']);
  const again = await t.sync(['x.txt']);

  assert.equal(again.summary.copied, 0);
  assert.equal(again.summary.skipped, 1);
  assert.ok(!fs.existsSync(path.join(t.dest, 'x_copy_2.txt')));
});

test('política skip e cancel em conflito', async () => {
  const t = setup();
  t.put('Documents/x.txt', 'v1');
  t.put('Documents/y.txt', 'y1');
  await t.sync(['x.txt', 'y.txt']);
  t.put('Documents/x.txt', 'v2 novo');
  t.put('Documents/y.txt', 'y2 novo');

  const skip = await t.sync(['x.txt'], { conflictPolicy: 'skip' });
  assert.equal(skip.operations[0].action, 'skipped_conflict');
  assert.ok(!fs.existsSync(path.join(t.dest, 'x_copy.txt')));

  const cancel = await t.sync(['x.txt', 'y.txt'], { conflictPolicy: 'cancel' });
  assert.equal(cancel.summary.cancelled, true);
  assert.equal(cancel.summary.copied, 0);
  assert.equal(fs.readFileSync(path.join(t.dest, 'x.txt'), 'utf8'), 'v1');
});

test('links simbólicos são ignorados e registrados', async () => {
  const t = setup();
  t.put('Documents/real/a.txt', 'A');
  t.put('Documents/outside/segredo.txt', 'S');
  fs.symlinkSync(path.join(t.phone, 'Documents/outside'), path.join(t.phone, 'Documents/real/atalho'));
  fs.symlinkSync(path.join(t.phone, 'Documents/outside/segredo.txt'), path.join(t.phone, 'Documents/real/link.txt'));

  const result = await t.sync(['real']);

  assert.equal(result.summary.copied, 1);
  assert.equal(result.summary.symlinksIgnored, 2);
  assert.ok(!fs.existsSync(path.join(t.dest, 'real/atalho')));
  assert.ok(!fs.existsSync(path.join(t.dest, 'real/link.txt')));
});

test('link simbólico selecionado diretamente é ignorado', async () => {
  const t = setup();
  t.put('Documents/outside/s.txt', 'S');
  fs.symlinkSync(path.join(t.phone, 'Documents/outside'), path.join(t.phone, 'Documents/atalho'));
  const result = await t.sync(['atalho']);
  assert.equal(result.summary.symlinksIgnored, 1);
  assert.equal(result.summary.copied, 0);
});

test('nomes com espaços e caracteres especiais', async () => {
  const t = setup();
  t.put("Documents/Meus Docs/relatório final (v2) 'x' & y.txt", 'ok');
  const result = await t.sync(['Meus Docs']);
  assert.equal(result.summary.copied, 1);
  assert.ok(fs.existsSync(path.join(t.dest, "Meus Docs/relatório final (v2) 'x' & y.txt")));
});

test('histórico, metadados e índice de versões', async () => {
  const t = setup();
  t.put('Documents/c.pdf', 'um');
  await t.sync(['c.pdf']);
  t.put('Documents/c.pdf', 'dois!');
  await t.sync(['c.pdf']);
  await t.sync(['c.pdf']); // mesmo conteúdo: não cria versão nova

  const events = t.history.read({ limit: 100 });
  assert.ok(events.some(e => e.phase === 'started'));
  const done = events.filter(e => e.phase === 'completed');
  assert.equal(done.length, 3);
  const first = done[done.length - 1];
  assert.equal(first.sourcePath, `${ROOT}/Documents/c.pdf`);
  assert.equal(first.relativePath, 'c.pdf');
  assert.equal(first.source.size, 2);
  assert.ok(first.source.modifiedAt && first.startedAt && first.completedAt);
  assert.match(first.sha256, /^[0-9a-f]{64}$/);

  const entry = Object.values(t.index.load().files)[0];
  assert.equal(entry.versions.length, 2);
  assert.equal(entry.sourcePath, `${ROOT}/Documents/c.pdf`);
});

test('data de modificação original é preservada', async () => {
  const t = setup();
  t.put('Documents/old.txt', 'old');
  const past = new Date('2020-01-02T03:04:05Z');
  fs.utimesSync(path.join(t.phone, 'Documents/old.txt'), past, past);
  await t.sync(['old.txt']);
  assert.equal(fs.statSync(path.join(t.dest, 'old.txt')).mtime.toISOString(), past.toISOString());
});

test('commitExclusive nunca sobrescreve (corrida)', () => {
  const dir = tmp('excl');
  const src = path.join(dir, 'src');
  const dst = path.join(dir, 'dst');
  fs.writeFileSync(src, 'novo');
  fs.writeFileSync(dst, 'existente');
  assert.deepEqual(commitExclusive(src, dst), { ok: false, reason: 'EEXIST' });
  assert.equal(fs.readFileSync(dst, 'utf8'), 'existente');
  assert.equal(path.basename(generateUniquePath(dst)), 'dst_copy');
});

test('sem arquivos temporários residuais', async () => {
  const t = setup();
  t.put('Documents/a.txt', 'a');
  await t.sync(['a.txt']);
  assert.deepEqual(fs.readdirSync(path.join(t.dest, '.async_tmp')), []);
});

test('falha em um arquivo não interrompe os demais', async () => {
  const t = setup();
  t.put('Documents/ok.txt', 'ok');
  t.put('Documents/ruim.txt', 'ruim');
  const original = t.android.pull.bind(t.android);
  t.android.pull = async (d, remote, dest) => {
    if (remote.endsWith('ruim.txt')) throw new Error('falha simulada');
    return original(d, remote, dest);
  };
  const result = await t.sync(['ok.txt', 'ruim.txt']);
  assert.equal(result.summary.copied, 1);
  assert.equal(result.summary.failed, 1);
  assert.ok(!fs.existsSync(path.join(t.dest, 'ruim.txt')));
});

test('itens fora da raiz selecionada são rejeitados', async () => {
  const t = setup();
  t.put('Outro/x.txt', 'x');
  const result = await runSync(
    { android: t.android, history: t.history, index: t.index },
    { deviceId: 'DEV1', sourceRoot: `${ROOT}/Documents`, selectedPaths: [`${ROOT}/Outro/x.txt`], destinationRoot: t.dest }
  );
  assert.equal(result.summary.failed, 1);
  assert.equal(fs.readdirSync(t.dest).filter(n => n !== '.async_tmp').length, 0);
});

test('normalizeAndroidPath e parseAndroidStat', () => {
  assert.equal(normalizeAndroidPath('/sdcard/DCIM'), `${ROOT}/DCIM`);
  assert.equal(normalizeAndroidPath('Download/'), `${ROOT}/Download`);
  assert.throws(() => normalizeAndroidPath('/sdcard/../data'));
  assert.throws(() => normalizeAndroidPath('/data/local'));

  const meta = parseAndroidStat('regular file|245760|0|1765650600|1765650700|/storage/emulated/0/a|b.pdf');
  assert.equal(meta.isRegular, true);
  assert.equal(meta.size, 245760);
  assert.equal(meta.createdAt, null);
  assert.equal(meta.path, '/storage/emulated/0/a|b.pdf');
  assert.equal(parseAndroidStat('symbolic link|10|0|1|1|/x').isSymlink, true);
  assert.equal(parseAndroidStat('regular empty file|0|0|1|1|/x').isRegular, true);
});

test('SHA-256 por streaming', async () => {
  const dir = tmp('hash');
  const file = path.join(dir, 'f');
  fs.writeFileSync(file, 'abc');
  assert.equal(await calculateSHA256(file), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
});
