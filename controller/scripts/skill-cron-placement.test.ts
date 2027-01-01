// Pins how a per-skill `cron:` fire speaks once its gates pass
// (scheduler.speakSkillCron, #2259).
//
// Two directions, and the OFF one is the one that matters most:
//
//  - SWITCH OFF IS THE PRE-#2259 STATION. djTalkOnlyBetweenTracks defaults off,
//    so this is every default install. The fire takes no claim and enters NO
//    talk-air scope. A scope is what suppressScheduledSpeechDuringHandoff and
//    the queue's one-boundary rule key on, so wrapping the immediate path would
//    start dropping cron speech during a show handoff on stations that never
//    touched the switch.
//  - SWITCH ON, the fire claims the boundary, speaks inside the 'next-track'
//    scope, and stands down before generating while a clip waits.
//
// STATE_DIR is redirected before the first import, like skill-cron-gates.test.ts.
//
// Run: `npm test -- skill-cron-placement`.

import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createTempDir, removeTempDir } from './test-utils/temp-dir.js';

const root = createTempDir(join(tmpdir(), 'subwave-skill-cron-placement-'));
process.env.STATE_DIR = root;

const settings = await import('../src/settings.js');
const { queue } = await import('../src/broadcast/queue.js');
const {
  clearSkillCronQueue,
  drainSkillCronQueue,
  PENDING_SKILL_CRON_MAX_AGE_MS,
  skillCronQueue,
  skillCronTalkClaim,
  speakSkillCron,
} = await import('../src/broadcast/scheduler.js');
const { currentTalkAir, inTalkAirScope, scheduledTalkAir, suppressScheduledSpeechDuringHandoff } =
  await import('../src/broadcast/talk-air.js');

const clip = (text: string) => [{ text, wavPath: join(root, `${text}.wav`), persona: null, meta: {} }];

// What the skill's speech would see from inside the fire.
async function fire(kind = 'news') {
  let seen: { air: string; scoped: boolean; droppedDuringHandoff: boolean } | null = null;
  await speakSkillCron(kind, scheduledTalkAir(), async () => {
    seen = {
      air: currentTalkAir(),
      scoped: inTalkAirScope(),
      droppedDuringHandoff: suppressScheduledSpeechDuringHandoff(kind, true),
    };
  });
  return seen;
}

test('with the switch off a cron fire speaks outside any scope, as before #2259', async () => {
  await settings.update({ djTalkOnlyBetweenTracks: false } as never);
  queue._pendingVoice = null;
  assert.deepEqual(await fire(), { air: 'immediate', scoped: false, droppedDuringHandoff: false },
    'a default station keeps airing cron speech during a show handoff');
});

test('with the switch off a waiting clip does not stand the fire down', async () => {
  await settings.update({ djTalkOnlyBetweenTracks: false } as never);
  queue._pendingVoice = null;
  queue.holdForNextTrack('station-id', clip('ident'));
  assert.notEqual(await fire(), null, 'no claim and no stand-down with the switch off');
  queue._pendingVoice = null;
});

test('with the switch on a cron fire speaks inside the next-track scope', async () => {
  await settings.update({ djTalkOnlyBetweenTracks: true } as never);
  queue._pendingVoice = null;
  assert.deepEqual(await fire(), { air: 'next-track', scoped: true, droppedDuringHandoff: true });
});

test('with the switch on a cron fire queues before generating while a clip waits', async () => {
  await settings.update({ djTalkOnlyBetweenTracks: true } as never);
  clearSkillCronQueue();
  queue._pendingVoice = null;
  queue.holdForNextTrack('station-id', clip('ident'));
  assert.equal(await fire(), null, 'the skill never ran');
  assert.equal(queue.pendingVoiceTalk()?.kind, 'station-id', 'and the ident keeps the boundary');
  assert.deepEqual(skillCronQueue().map((e) => e.kind), ['news'], 'and the fire waits in the queue');
  clearSkillCronQueue();
  queue._pendingVoice = null;
});

test('a claim carries the moment it was taken, so the 20-minute pending bound applies', async t => {
  // talkTick hands the claim to the planner as pending speech. Stamped with
  // each tick's own now, a fire stuck generating would hold every row forever;
  // stamped with the claim time it ages out like any waiting clip.
  await settings.update({ djTalkOnlyBetweenTracks: true } as never);
  queue._pendingVoice = null;
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  const seen: unknown[] = [];
  await speakSkillCron('news', 'next-track', async () => {
    seen.push(skillCronTalkClaim());
    t.mock.timers.tick(25 * 60_000);
    seen.push(skillCronTalkClaim());
  });
  const claim = { kind: 'news', queuedAt: 1_000_000, generating: true };
  assert.deepEqual(seen, [claim, claim], 'the claim does not refresh while the fire generates');
  assert.equal(skillCronTalkClaim(), null, 'and it is released with the fire');
});

test('with the switch off a cron fire takes no claim', async () => {
  await settings.update({ djTalkOnlyBetweenTracks: false } as never);
  let claim: unknown = 'unset';
  await speakSkillCron('news', 'immediate', async () => { claim = skillCronTalkClaim(); });
  assert.equal(claim, null);
});

test('with the switch on a cron fire queues instead of dropping while a clip waits', async () => {
  await settings.update({ djTalkOnlyBetweenTracks: true } as never);
  clearSkillCronQueue();
  queue._pendingVoice = null;
  queue.holdForNextTrack('station-id', clip('ident'));
  assert.equal(await fire('sky-events'), null, 'the skill did not run while busy');
  assert.equal(queue.pendingVoiceTalk()?.kind, 'station-id', 'and the ident keeps the boundary');
  assert.deepEqual(skillCronQueue().map((e) => e.kind), ['sky-events'], 'sky-events is queued');

  // Duplicate fire while queued does not enqueue twice.
  assert.equal(await fire('sky-events'), null);
  assert.deepEqual(skillCronQueue().map((e) => e.kind), ['sky-events']);

  // Still busy — drain leaves it queued.
  assert.equal(drainSkillCronQueue(), null);
  assert.deepEqual(skillCronQueue().map((e) => e.kind), ['sky-events']);

  // Boundary clears — drain runs the queued cron in next-track scope and claims it.
  queue._pendingVoice = null;
  let seenClaim: unknown = null;
  let seenAir = '';
  clearSkillCronQueue();
  queue.holdForNextTrack('station-id', clip('ident'));
  await speakSkillCron('holiday-greetings', 'next-track', async () => {
    seenClaim = skillCronTalkClaim();
    seenAir = currentTalkAir();
  });
  queue._pendingVoice = null;
  const p = drainSkillCronQueue();
  assert.ok(p, 'drain started the queued cron');
  assert.equal(skillCronTalkClaim()?.kind, 'holiday-greetings', 'claim is taken synchronously');
  await p;
  assert.equal(seenAir, 'next-track');
  assert.equal((seenClaim as { kind?: string } | null)?.kind, 'holiday-greetings');
  assert.equal(skillCronTalkClaim(), null, 'claim is released after drain');
  assert.equal(skillCronQueue().length, 0);
});

test('queued cron entries expire after PENDING_SKILL_CRON_MAX_AGE_MS', async () => {
  await settings.update({ djTalkOnlyBetweenTracks: true } as never);
  clearSkillCronQueue();
  queue._pendingVoice = null;
  queue.holdForNextTrack('station-id', clip('ident'));
  let ran = false;
  await speakSkillCron('sky-events', 'next-track', async () => { ran = true; });
  assert.equal(skillCronQueue().length, 1);

  queue._pendingVoice = null;
  const future = Date.now() + PENDING_SKILL_CRON_MAX_AGE_MS + 1;
  assert.equal(drainSkillCronQueue(future), null);
  assert.equal(ran, false, 'expired cron does not fire');
  assert.equal(skillCronQueue().length, 0);
});

test('queued cron drains in FIFO order across multiple skills', async () => {
  await settings.update({ djTalkOnlyBetweenTracks: true } as never);
  clearSkillCronQueue();
  queue._pendingVoice = null;
  queue.holdForNextTrack('station-id', clip('ident'));
  const order: string[] = [];
  await speakSkillCron('holiday-greetings', 'next-track', async () => { order.push('holiday-greetings'); });
  await speakSkillCron('sky-events', 'next-track', async () => { order.push('sky-events'); });
  assert.deepEqual(skillCronQueue().map((e) => e.kind), ['holiday-greetings', 'sky-events']);

  queue._pendingVoice = null;
  await drainSkillCronQueue();
  await drainSkillCronQueue();
  assert.deepEqual(order, ['holiday-greetings', 'sky-events']);
});

test.after(async () => {
  clearSkillCronQueue();
  queue._pendingVoice = null;
  await settings.update({ djTalkOnlyBetweenTracks: false } as never);
  await removeTempDir(root);
});
