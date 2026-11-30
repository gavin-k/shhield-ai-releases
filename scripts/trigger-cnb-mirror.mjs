// Asks the CNB release repository to pull the version just published instead of waiting for its two-hourly schedule.
// The repository's api_trigger_mirror pipeline runs mirror.mjs; the schedule stays as the fallback when this call fails.
import { pathToFileURL } from 'node:url';

export async function triggerMirror({ token, repository, send = fetch }) {
  if (!token) return '::warning::CNB_TRIGGER_TOKEN is not set; the scheduled CNB mirror will pick up this version';
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]*(?:\/[A-Za-z0-9][A-Za-z0-9_.-]*)+$/.test(repository ?? '')) throw new Error('Invalid CNB release repository');
  const response = await send(`https://api.cnb.cool/${repository}/-/build/start`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.cnb.api+json', 'Content-Type': 'application/json' },
    body: JSON.stringify({ branch: 'main', event: 'api_trigger_mirror' }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error(`CNB build start returned HTTP ${response.status}`);
  const result = await response.json();
  if (result?.success !== true) throw new Error('CNB did not start the mirror build');
  return `CNB mirror build ${result.sn} started`;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    console.log(await triggerMirror({ token: process.env.CNB_TRIGGER_TOKEN, repository: process.env.CNB_RELEASE_REPOSITORY }));
  } catch (error) {
    // The step continues on error; the annotation keeps the miss visible on the run summary.
    console.log(`::warning::CNB mirror was not started (${error.message}); the two-hourly schedule will pick this version up`);
    process.exitCode = 1;
  }
}
