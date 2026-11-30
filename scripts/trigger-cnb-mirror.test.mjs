import assert from 'node:assert/strict';
import { triggerMirror } from './trigger-cnb-mirror.mjs';

const calls = [];
const reply = (status, body) => async (url, init) => { calls.push({ url, init }); return new Response(JSON.stringify(body), { status }); };
const token = 'secret-token-value';
const repository = 'shhield-ai/shhield-ai-releases';

assert.match(await triggerMirror({ token: '', repository, send: reply(200, {}) }), /not set/);
assert.equal(calls.length, 0, 'a missing token must not call CNB');

assert.equal(await triggerMirror({ token, repository, send: reply(200, { success: true, sn: 'cnb-1' }) }), 'CNB mirror build cnb-1 started');
assert.equal(calls[0].url, 'https://api.cnb.cool/shhield-ai/shhield-ai-releases/-/build/start');
assert.equal(calls[0].init.method, 'POST');
assert.equal(calls[0].init.headers.Authorization, `Bearer ${token}`);
assert.deepEqual(JSON.parse(calls[0].init.body), { branch: 'main', event: 'api_trigger_mirror' }, 'only branch and event are sent');

for (const [send, pattern] of [[reply(403, { message: 'forbidden' }), /HTTP 403/], [reply(200, { success: false }), /did not start/]]) {
  const error = await triggerMirror({ token, repository, send }).catch(error => error);
  assert.match(error.message, pattern);
  assert.ok(!error.message.includes(token), 'errors must not print the token');
}
for (const bad of ['x/..', 'x/../y', '-x/y', 'x/y?z']) await assert.rejects(triggerMirror({ token, repository: bad, send: reply(200, {}) }), /Invalid CNB release repository/, bad);
console.log('PASS CNB mirror trigger');
