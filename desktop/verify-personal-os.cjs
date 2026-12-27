/* oxlint-disable typescript/no-require-imports */
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { PersonalOsStore } = require('./personal-os-store.cjs');

(async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'xike-personal-os-'));
  const oldPath = path.join(root, 'qishi-state.json');
  const dbPath = path.join(root, 'qishi-personal-os.sqlite');
  let store;
  let reopened;
  let integrityStore;
  let integrityReopened;
  let limitStore;
  try {
    const legacy = {
      tasks: [{ id: 'task-1', title: '复习', status: 'scheduled', scheduledEventId: 'event-1' }],
      events: [{ id: 'event-1', title: '复习', taskId: 'task-1', date: '2026-09-24', week: 4, day: 4, row: 1, startTime: '10:00', endTime: '11:00' }],
      courses: [{ id: 'course-1', day: 3, row: 1, span: 1, activeWeeks: [4], time: '10:00–11:00' }], ai: { encryptedKey: 'ciphertext-fixture' }, materials: [{ id: 'asset-1', storedPath: 'placeholder' }],
    };
    await fs.writeFile(oldPath, JSON.stringify(legacy));
    store = await new PersonalOsStore(dbPath).open(oldPath, {});
    assert.equal(store.readState().tasks[0].id, 'task-1');
    assert.equal(store.readState().events[0].taskId, 'task-1');
    assert.equal(store.listModels().calendarBlocks[0].startAt, '2026-09-24T02:00:00.000Z');
    assert.equal(store.listModels().calendarBlocks[0].endAt, '2026-09-24T03:00:00.000Z');
    assert.equal(store.listModels().calendarBlocks[0].timeZone, 'Asia/Shanghai');
    assert.equal(store.readState().ai.encryptedKey, legacy.ai.encryptedKey);
    assert.deepEqual(JSON.parse(await fs.readFile(`${oldPath}.pre-personal-os.bak`, 'utf8')), legacy);
    assert.equal(store.listModels().activitySessions.length, 0, 'legacy completion must not invent actual work');
    const initialPlan = store.captureDailyPlan('2026-09-24', new Date('2026-09-23T23:00:00Z'));
    assert.equal(initialPlan.blocks.length, 1);

    store.savePatch({ events: [legacy.events[0], { ...legacy.events[0], id: 'event-2', startTime: '12:00', endTime: '13:00' }] });
    assert.equal(store.listModels().calendarBlocks.filter((item) => item.taskId === 'task-1').length, 2);
    const before = store.getRevision();
    assert.throws(() => store.savePatch({ events: [{ ...legacy.events[0], endTime: '09:00' }] }), /时间无效/);
    assert.equal(store.getRevision(), before);
    assert.equal(store.readState().events.length, 2);

    const proposal = store.createProposal([{ type: 'upsert', id: 'event-1', title: '复习', date: '2026-09-25', startTime: '10:00', endTime: '11:00' }], null, new Date('2026-09-23T00:00:00Z'));
    const applied = store.applyProposal(proposal.id, new Date('2026-09-23T01:00:00Z'));
    assert.equal(applied.events.find((item) => item.id === 'event-1').date, '2026-09-25');
    assert.throws(() => store.applyProposal(proposal.id, new Date('2026-09-23T01:00:00Z')), /已处理/);
    const stale = store.createProposal([{ type: 'upsert', id: 'event-1', title: '复习', date: '2026-09-26', startTime: '10:00', endTime: '11:00' }], null, new Date('2026-09-23T00:00:00Z'));
    store.savePatch({ events: [...applied.events, { ...legacy.events[0], id: 'event-3', startTime: '14:00', endTime: '15:00' }] });
    assert.throws(() => store.applyProposal(stale.id, new Date('2026-09-23T01:00:00Z')), /已变化/);
    assert.throws(() => store.savePatch({ courses: [] }), /课程记录保持固定/);
    const courseConflict = store.createProposal([{ type: 'upsert', title: '不能覆盖课程', date: '2026-09-23', startTime: '10:00', endTime: '11:00' }], null, new Date('2026-09-23T00:00:00Z'));
    assert.throws(() => store.applyProposal(courseConflict.id, new Date('2026-09-23T01:00:00Z')), /冲突|重叠/);

    const start = store.recordSession({ type: 'start', id: 'session-1', taskId: 'task-1', blockId: 'event-1' }, new Date('2026-09-24T02:00:00Z'));
    assert.equal(store.recordSession({ type: 'start', id: 'session-1' }, new Date('2026-09-24T02:00:01Z')).id, start.id);
    const paused = store.recordSession({ type: 'pause', sessionId: start.id }, new Date('2026-09-24T02:10:00Z'));
    assert.equal(paused.activeSeconds, 600);
    store.recordSession({ type: 'resume', sessionId: start.id }, new Date('2026-09-24T02:15:00Z'));
    const done = store.recordSession({ type: 'finish', sessionId: start.id }, new Date('2026-09-24T02:30:00Z'));
    assert.equal(done.activeSeconds, 1500);
    assert.equal(store.readState().tasks[0].status, 'scheduled');
    const review = store.reviewDay('2026-09-24', '已核对');
    assert.equal(review.facts.focusSeconds, 1500);
    assert.equal(review.facts.scheduledBlocks, 1);
    assert.equal(review.facts.addedBlocks, 2);
    assert.equal(review.facts.planSource, 'snapshot');
    assert.equal(store.listReviews()[0].narrative, '已核对');
    store.recordSession({ type: 'start', id: 'session-2', taskId: 'task-1' }, new Date('2026-09-24T04:00:00Z'));
    store.recordSession({ type: 'pause', sessionId: 'session-2' }, new Date('2026-09-24T04:01:00Z'));
    reopened = await new PersonalOsStore(dbPath).open(oldPath, {});
    assert.equal(reopened.readState().events.length, 3);
    assert.equal(reopened.listReviews().length, 1);
    assert.equal(reopened.readState().ai.encryptedKey, legacy.ai.encryptedKey);
    assert.equal(reopened.listModels().activitySessions.find((item) => item.id === 'session-2').status, 'interrupted');
    assert.equal(reopened.factsForDay('2026-09-24').focusSeconds, 1560, 'completed focus segments survive restart');
    const backupPath = path.join(root, 'export.sqlite');
    await store.backupTo(backupPath);
    const copy = await new PersonalOsStore(backupPath).open(oldPath, {});
    assert.equal(copy.readState().events.length, 3);
    assert.equal(copy.listReviews().length, 1);
    copy.close();

    // Regression: single running session enforced on resume, truthful start replay, and rest blocks excluded from missingExecutionData
    const integrityDbPath = path.join(root, 'focus-integrity.sqlite');
    const integrityLegacyPath = path.join(root, 'focus-integrity-legacy.json');
    integrityStore = await new PersonalOsStore(integrityDbPath).open(integrityLegacyPath, {});
    const s1 = integrityStore.recordSession({ type: 'start', id: 'focus-s1' }, new Date('2026-09-25T02:00:00Z'));
    assert.deepEqual(s1, { id: 'focus-s1', status: 'running', activeSeconds: 0, startedAt: '2026-09-25T02:00:00.000Z', endedAt: null });
    assert.deepEqual(
      integrityStore.recordSession({ type: 'start', id: 'focus-s1' }, new Date('2026-09-25T02:00:30Z')),
      s1,
    );
    const s1Paused = integrityStore.recordSession({ type: 'pause', sessionId: 'focus-s1' }, new Date('2026-09-25T02:05:00Z'));
    assert.equal(s1Paused.activeSeconds, 300);
    assert.deepEqual(
      integrityStore.recordSession({ type: 'start', id: 'focus-s1' }, new Date('2026-09-25T02:05:30Z')),
      { id: 'focus-s1', status: 'paused', activeSeconds: 300, startedAt: '2026-09-25T02:00:00.000Z', endedAt: null },
    );
    integrityStore.recordSession({ type: 'start', id: 'focus-s2' }, new Date('2026-09-25T02:06:00Z'));
    assert.throws(
      () => integrityStore.recordSession({ type: 'resume', sessionId: 'focus-s1' }, new Date('2026-09-25T02:07:00Z')),
      /已有正在进行的专注/,
    );
    const afterRejectedResume = integrityStore.listModels().activitySessions;
    assert.equal(afterRejectedResume.filter((item) => item.status === 'running').length, 1);
    assert.equal(afterRejectedResume.find((item) => item.id === 'focus-s1').status, 'paused');
    const s2Done = integrityStore.recordSession({ type: 'finish', sessionId: 'focus-s2' }, new Date('2026-09-25T02:16:00Z'));
    assert.equal(s2Done.activeSeconds, 600);
    const s1Resumed = integrityStore.recordSession({ type: 'resume', sessionId: 'focus-s1' }, new Date('2026-09-25T02:17:00Z'));
    assert.equal(s1Resumed.status, 'running');
    const s1Done = integrityStore.recordSession({ type: 'finish', sessionId: 'focus-s1' }, new Date('2026-09-25T02:22:00Z'));
    assert.equal(s1Done.activeSeconds, 600);
    assert.equal(integrityStore.factsForDay('2026-09-25').focusSeconds, 1200);
    assert.deepEqual(
      integrityStore.recordSession({ type: 'start', id: 'focus-s1' }, new Date('2026-09-25T02:25:00Z')),
      { id: 'focus-s1', status: 'completed', activeSeconds: 600, startedAt: '2026-09-25T02:00:00.000Z', endedAt: '2026-09-25T02:22:00.000Z' },
    );
    integrityStore.recordSession({ type: 'start', id: 'focus-s3' }, new Date('2026-09-25T03:00:00Z'));
    assert.deepEqual(
      integrityStore.recordSession({ type: 'start', id: 'focus-s1' }, new Date('2026-09-25T03:01:00Z')),
      { id: 'focus-s1', status: 'completed', activeSeconds: 600, startedAt: '2026-09-25T02:00:00.000Z', endedAt: '2026-09-25T02:22:00.000Z' },
    );
    integrityStore.recordSession({ type: 'cancel', sessionId: 'focus-s3' }, new Date('2026-09-25T03:02:00Z'));
    assert.deepEqual(
      integrityStore.recordSession({ type: 'start', id: 'focus-s3' }, new Date('2026-09-25T03:03:00Z')),
      { id: 'focus-s3', status: 'cancelled', activeSeconds: 120, startedAt: '2026-09-25T03:00:00.000Z', endedAt: '2026-09-25T03:02:00.000Z' },
    );
    integrityStore.recordSession({ type: 'start', id: 'focus-s4' }, new Date('2026-09-25T04:00:00Z'));
    integrityStore.recordSession({ type: 'pause', sessionId: 'focus-s4' }, new Date('2026-09-25T04:01:00Z'));
    integrityReopened = await new PersonalOsStore(integrityDbPath).open(integrityLegacyPath, {});
    assert.deepEqual(
      integrityReopened.recordSession({ type: 'start', id: 'focus-s4' }, new Date('2026-09-25T04:05:00Z')),
      { id: 'focus-s4', status: 'interrupted', activeSeconds: 60, startedAt: '2026-09-25T04:00:00.000Z', endedAt: null },
    );
    integrityReopened.savePatch({
      events: [
        { id: 'rest-only', title: '午休', date: '2026-09-27', startTime: '12:00', endTime: '12:30', completed: true, isRest: true },
        { id: 'rest-mixed', title: '休息', date: '2026-09-26', startTime: '12:00', endTime: '12:30', completed: true, isRest: true },
        { id: 'work-missing', title: '阅读', date: '2026-09-26', startTime: '14:00', endTime: '15:00', completed: true },
        { id: 'work-tracked', title: '编码', date: '2026-09-26', startTime: '15:30', endTime: '16:30', completed: true },
        { id: 'work-open', title: '预习', date: '2026-09-26', startTime: '17:00', endTime: '18:00', completed: false },
      ],
    });
    integrityReopened.recordSession({ type: 'start', id: 'focus-work-tracked', blockId: 'work-tracked' }, new Date('2026-09-26T07:30:00Z'));
    integrityReopened.recordSession({ type: 'finish', sessionId: 'focus-work-tracked' }, new Date('2026-09-26T08:00:00Z'));
    const restOnlyFacts = integrityReopened.factsForDay('2026-09-27');
    assert.equal(restOnlyFacts.completedBlocks, 0);
    assert.equal(restOnlyFacts.missingExecutionData, 0);
    assert.equal(integrityReopened.reviewDay('2026-09-27', '休息日').facts.missingExecutionData, 0);
    const mixedDayFacts = integrityReopened.factsForDay('2026-09-26');
    assert.equal(mixedDayFacts.completedBlocks, 2);
    assert.equal(mixedDayFacts.missingExecutionData, 1);

    limitStore = await new PersonalOsStore(path.join(root, 'review-limit.sqlite')).open(path.join(root, 'missing-legacy.json'), {});
    for (let i = 1; i <= 55; i += 1) limitStore.reviewDay('2026-09-24', `day1-v${i}`);
    for (let i = 1; i <= 50; i += 1) limitStore.reviewDay('2026-09-25', `day2-v${i}`);
    assert.equal(limitStore.listReviews().length, 30);
    assert.equal(limitStore.listReviews(undefined).length, 30);
    for (const invalidLimit of [
      Number.NaN,
      'abc',
      '',
      '   ',
      null,
      {},
      [],
      true,
      false,
      Symbol('limit'),
      10n,
      { valueOf() { throw new Error('unexpected coercion'); } },
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      'Infinity',
      '-Infinity',
    ]) {
      assert.equal(limitStore.listReviews(invalidLimit).length, 30);
    }
    const truncated = limitStore.listReviews(2.9);
    assert.equal(truncated.length, 2);
    assert.deepEqual(truncated.map((item) => [item.date, item.version]), [['2026-09-25', 50], ['2026-09-25', 49]]);
    assert.equal(limitStore.listReviews(' 3.7 ').length, 3);
    for (const lowLimit of [0.9, 0, -0, -5, '0', '-12']) {
      assert.equal(limitStore.listReviews(lowLimit).length, 1);
    }
    assert.equal(limitStore.listReviews(1).length, 1);
    assert.equal(limitStore.listReviews(100).length, 100);
    assert.equal(limitStore.listReviews(500).length, 100);
    assert.equal(limitStore.listReviews('500').length, 100);

    for (const filename of ['package.json', 'desktop/package.json']) {
      const manifest = JSON.parse(await fs.readFile(path.join(__dirname, '..', filename), 'utf8'));
      assert(manifest.build.files.some(item =>
        typeof item === 'string' ? item.endsWith('personal-os-store.cjs')
          : item.to === 'desktop' && item.filter?.includes('personal-os-store.cjs')));
    }
    console.log('PASS: SQLite migration, backup, rollback, linked blocks, proposal revision, focus segments, review and reopen');
  } finally {
    limitStore?.close();
    integrityReopened?.close();
    integrityStore?.close();
    reopened?.close();
    store?.close();
    assert(path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep), 'Unsafe cleanup');
    await fs.rm(root, { recursive: true, force: true });
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });
