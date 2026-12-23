const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Datastore = require('@seald-io/nedb');
const webpack = require('webpack');
const rendererConfig = require('../webpack.renderer.config');

async function verifyDatabase() {
  const db = new Datastore({ inMemoryOnly: true });
  const call = (method, ...args) => new Promise((resolve, reject) => {
    db[method](...args, (error, value) => error ? reject(error) : resolve(value));
  });
  await call('insert', { name: 'sample', value: 1 });
  await call('update', { name: 'sample' }, { $set: { value: 2 } }, {});
  const result = await call('findOne', { name: 'sample' });
  assert.equal(result.value, 2);
}

async function verifyImageOutput() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'sabatora-image-'));
  try {
    const imagePath = path.resolve('build/icon.png');
    const entryPath = path.join(directory, 'entry.js');
    fs.writeFileSync(entryPath, `module.exports = require(${JSON.stringify(imagePath)});`);
    const rule = rendererConfig.module.rules.find(item => item.test && item.test.test('example.png'));
    assert.ok(rule, '画像用の webpack ルールが必要です');
    const stats = await new Promise((resolve, reject) => webpack({
      mode: 'development', entry: entryPath,
      output: { path: path.join(directory, 'out'), filename: 'bundle.js', hashFunction: 'sha256' },
      module: { rules: [rule] }
    }, (error, result) => error ? reject(error) : resolve(result)));
    assert.equal(stats.hasErrors(), false, stats.toString({ all: false, errors: true }));
    const asset = stats.toJson({ all: false, assets: true }).assets.find(item => item.name.endsWith('.png'));
    assert.ok(asset, '画像が出力されている必要があります');
    assert.deepEqual(fs.readFileSync(path.join(directory, 'out', asset.name)), fs.readFileSync(imagePath));
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

(async () => {
  await verifyDatabase();
  await verifyImageOutput();
  console.log('@seald-io/nedb と webpack の画像出力を確認しました。');
})().catch(error => { console.error(error); process.exitCode = 1; });
