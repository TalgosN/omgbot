const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

function compile(file, name, mocks) {
  const source = fs.readFileSync(path.join(__dirname, '../kpi_static', file), 'utf8').replace(/\r\n/g, '\n');
  const match = source.match(new RegExp(`^( *)(?:async )?function ${name}\\(`, 'm'));
  const end = source.indexOf(`\n${match[1]}}\n`, match.index);
  return new Function(...Object.keys(mocks), `${source.slice(match.index, end + match[1].length + 2)}; return ${name};`)(...Object.values(mocks));
}

async function test() {
  const timers = { setTimeout: (callback, delay) => { if (delay <= 5000) callback(); return 1; }, clearTimeout() {} };
  for (const [options, statuses, expected] of [
    [{}, [503, 200], 2], [{}, [401], 1], [{ method: 'POST' }, [503], 1],
    [{}, [504, 504], 2],
  ]) {
    let calls = 0;
    const request = compile('app_ux.js', 'request', {
      ...timers, AbortController,
      fetch: async () => ({ status: statuses[calls++], headers: { get: () => '5' } }),
    });
    await request('/api/test', options);
    assert.equal(calls, expected, 'Only safe requests may be retried, once');
  }
  let calls = 0;
  const request = compile('app_ux.js', 'request', {
    ...timers, AbortController, fetch: async () => { calls += 1; throw new TypeError('offline'); },
  });
  await assert.rejects(request('/submit', { method: 'POST' }));
  assert.equal(calls, 1, 'A failed write must never be automatically resubmitted');

  const confirm = compile('app_ux.js', 'confirmResult', timers);
  calls = 0;
  const result = await confirm(async () => {
    calls += 1;
    if (calls === 1) throw new Error('lost response');
    return { completed: calls === 3 };
  }, (value) => value.completed);
  assert.equal(result.completed, true);
  assert.equal(calls, 3);
  assert.equal(await confirm(async () => ({ completed: false }), (value) => value.completed), null);

  let released = 0;
  const canvas = { getContext: () => ({ drawImage() {} }), toBlob: (callback) => callback({ size: 100000 }) };
  const compress = compile('shift_tasks.js', 'compressTaskPhoto', {
    URL: { createObjectURL: () => 'blob:test', revokeObjectURL: () => { released += 1; } },
    Image: class { constructor() { this.naturalWidth = 3200; this.naturalHeight = 2400; } set src(value) { this.onload(); } },
    document: { createElement: () => canvas },
    File: class { constructor(blobs, name, options) { this.size = blobs[0].size; this.name = name; this.type = options.type; } },
  });
  const compressed = await compress({ size: 2000000, type: 'image/jpeg', name: 'photo.jpg' });
  assert.equal(compressed.size, 100000);
  assert.equal(canvas.width, 1600);
  assert.equal(canvas.height, 1200);
  assert.equal(released, 1);
  const video = { size: 2000000, type: 'video/mp4' };
  assert.equal(await compress(video), video);
  console.log('9 reliability scenarios passed');
}

test().catch((error) => { console.error(error); process.exitCode = 1; });
