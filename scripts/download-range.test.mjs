import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { nextPointer } from './mirror-distribution.mjs';
import worker, { byteRange } from '../download/worker.mjs';

assert.deepEqual(byteRange('bytes=0-0', 10), { offset: 0, length: 1 });
assert.deepEqual(byteRange('bytes=4-', 10), { offset: 4, length: 6 });
assert.deepEqual(byteRange('bytes=-3', 10), { offset: 7, length: 3 });
assert.deepEqual(byteRange('bytes=-30', 10), { offset: 0, length: 10 });
assert.deepEqual(byteRange('bytes=8-99', 10), { offset: 8, length: 2 }, 'an end past the object is clamped');
for (const header of ['bytes=10-', 'bytes=10-12', 'bytes=-0']) assert.equal(byteRange(header, 10), false, header);
assert.equal(byteRange('bytes=0-0', 0), false);
assert.equal(byteRange('bytes=-5', 0), null, 'a suffix range on an empty object has no valid Content-Range');
for (const header of ['bytes=0-1,5-6', 'bytes=5-2', 'bytes=-', 'items=0-1', 'bytes= 0-1', '']) assert.equal(byteRange(header, 10), null, header);

const candidate = { channel: 'staging', version: '1.0.20', source_sha: 'a'.repeat(40), run_id: '123', run_attempt: '2',
  files: [{ name: 'Shhield-AI-Staging-1.0.20-macos-arm64.zip' }] };
const pointer = nextPointer(candidate, 'b'.repeat(64));
const stable = nextPointer({ ...candidate, channel: 'production' }, 'c'.repeat(64));
const name = candidate.files[0].name;
const bytes = Buffer.from(Array.from({ length: 1000 }, (_, index) => index % 251));
const objects = new Map([
  ['_channels/staging.json', Buffer.from(JSON.stringify(pointer))],
  [pointer.prefix + 'update.json', Buffer.from('{"version":"1.0.20"}')],
  [pointer.prefix + name, bytes],
  ['_store/staging/store-catalog.json', Buffer.from('{"catalog":true}')],
  [stable.prefix + 'Shhield-AI-1.0.20-macos-arm64.zip', bytes],
]);
const ranges = [];
function stored(key, options) {
  if (!objects.has(key)) return null;
  const whole = objects.get(key);
  ranges.push(options?.range ?? null);
  const body = options?.range ? whole.subarray(options.range.offset, options.range.offset + options.range.length) : whole;
  return { size: whole.length, httpEtag: '"etag"', json: async () => JSON.parse(whole), body: new Response(body).body,
    writeHttpMetadata: headers => headers.set('Content-Type', 'application/octet-stream') };
}
const env = { RELEASES: { get: async (key, options) => stored(key, options), head: async key => stored(key) } };
const get = (pathname, init) => worker.fetch(new Request('https://download.shhield.ai' + pathname, init), env);
const file = '/' + pointer.prefix + name;
const range = header => get(file, { headers: { Range: header } });

const whole = await get(file);
assert.equal(whole.status, 200);
assert.equal(whole.headers.get('accept-ranges'), 'bytes');
assert.equal(whole.headers.get('content-length'), '1000');
assert.equal(whole.headers.get('content-range'), null);
assert.deepEqual(Buffer.from(await whole.arrayBuffer()), bytes);

for (const [header, offset, length] of [['bytes=0-0', 0, 1], ['bytes=990-', 990, 10], ['bytes=-5', 995, 5], ['bytes=600-5000', 600, 400]]) {
  const response = await range(header);
  assert.equal(response.status, 206, header);
  assert.equal(response.headers.get('content-range'), `bytes ${offset}-${offset + length - 1}/1000`, header);
  assert.equal(response.headers.get('content-length'), String(length), header);
  assert.equal(response.headers.get('x-shhield-distribution'), 'r2');
  assert.equal(response.headers.get('cache-control'), 'no-store', 'staging packages stay uncached');
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes.subarray(offset, offset + length), header);
}

const unsatisfiable = await range('bytes=1000-');
assert.equal(unsatisfiable.status, 416, 'a resume past the end must not become a retried 503');
assert.equal(unsatisfiable.headers.get('content-range'), 'bytes */1000');
for (const header of ['bytes=0-1,5-6', 'bytes=9-2', 'nonsense']) {
  const response = await range(header);
  assert.equal(response.status, 200, header);
  assert.equal(response.headers.get('content-length'), '1000', header);
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes, header);
}

const parts = [];
for (let offset = 0; offset < 1000; offset += 300) parts.push(Buffer.from(await (await range(`bytes=${offset}-${offset + 299}`)).arrayBuffer()));
const digest = value => createHash('sha256').update(value).digest('hex');
assert.equal(digest(Buffer.concat(parts)), digest(bytes), 'segments reassemble into the published file');

const published = await get('/' + stable.prefix + 'Shhield-AI-1.0.20-macos-arm64.zip', { headers: { Range: 'bytes=10-19' } });
assert.equal(published.status, 206);
assert.equal(published.headers.get('cache-control'), 'public, max-age=31536000, immutable');
assert.deepEqual(Buffer.from(await published.arrayBuffer()), bytes.subarray(10, 20));

env.RELEASES.get = async () => { throw new Error('R2 unavailable'); };
assert.equal((await range('bytes=0-0')).status, 503);
env.RELEASES.get = async (key, options) => stored(key, options);

const head = await get(file, { method: 'HEAD', headers: { Range: 'bytes=0-0' } });
assert.equal(head.status, 200);
assert.equal(head.headers.get('content-length'), '1000');
assert.equal(await head.text(), '');
assert.equal((await get('/' + pointer.prefix + 'missing.zip', { headers: { Range: 'bytes=0-0' } })).status, 404);

ranges.length = 0;
for (const pathname of ['/staging/update.json', '/staging/store-catalog.json', '/' + pointer.prefix + 'update.json']) {
  const response = await get(pathname, { headers: { Range: 'bytes=0-0' } });
  assert.equal(response.status, 200, pathname);
  assert.equal(response.headers.get('accept-ranges'), null, pathname);
  assert.ok((await response.text()).length > 1, pathname);
}
assert.ok(ranges.every(value => value === null), 'pointer and store routes never read a range');
console.log('PASS Worker byte ranges for package files');
