const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const micromatch = require('micromatch');
const tar = require('tar');

test('glob matching preserves common webpack patterns', () => {
  const files = ['src/main.ts', 'src/app.tsx', 'src/style.css', 'test/app.spec.ts'];
  assert.deepEqual(micromatch(files, 'src/**/*.{ts,tsx}'), ['src/main.ts', 'src/app.tsx']);
  assert.deepEqual(micromatch.braces('file-{1..3}.js', { expand: true }), [
    'file-1.js', 'file-2.js', 'file-3.js'
  ]);
});

test('tar creates and extracts an archive', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'sabatora-tar-'));
  try {
    const source = path.join(root, 'source');
    const output = path.join(root, 'output');
    const archive = path.join(root, 'test.tar.gz');
    await fs.mkdir(source);
    await fs.mkdir(output);
    await fs.writeFile(path.join(source, 'sample.txt'), 'sample');
    await tar.create({ cwd: source, file: archive, gzip: true }, ['sample.txt']);
    await tar.extract({ cwd: output, file: archive });
    assert.equal(await fs.readFile(path.join(output, 'sample.txt'), 'utf8'), 'sample');
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
