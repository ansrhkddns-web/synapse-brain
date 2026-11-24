import { test } from 'node:test';
import assert from 'node:assert/strict';
import { autoKpi, weekBounds } from '../lib/autokpi.mjs';

// 2026-11-26(목) 10:00 한국 시간
const NOW = Date.parse('2026-11-26T01:00:00Z');

test('자동 지표: 주는 한국 시간 월요일 0시부터', () => {
  assert.deepEqual(weekBounds(NOW), { thisWeek: '2026-11-23T00:00', lastWeek: '2026-11-16T00:00' });
  // 일요일 밤 23시(한국)는 아직 지난 주가 아니라 그 주
  assert.equal(weekBounds(Date.parse('2026-11-29T14:00:00Z')).thisWeek, '2026-11-23T00:00');
  // 월요일 0시 10분(한국) = 일요일 15:10 UTC → 새 주
  assert.equal(weekBounds(Date.parse('2026-11-29T15:10:00Z')).thisWeek, '2026-11-30T00:00');
});

test('자동 지표: 끝낸 일·일정 처리·스킬 반영을 이번 주와 지난 주로 센다', () => {
  const m = autoKpi({
    now: NOW,
    tasks: [
      { status: '완료', updated: '2026-11-24T09:00' },
      { status: '완료', updated: '2026-11-23T00:00' },
      { status: '완료', updated: '2026-11-20T10:00' },
      { status: '완료', updated: '2026-11-10T10:00' },                       // 그 전 주 — 안 셈
      { status: '검수', updated: '2026-11-24T09:00' },                       // 끝나지 않음
      { status: '완료', updated: '2026-11-24T09:00', tags: ['코덱스호출'] }, // 자동 묶음 기록
    ],
    doneItems: [{ at: '2026-11-24T09:25' }, { at: '2026-11-18T10:00' }, { at: '2026-11-17T10:00' }],
    decisions: [
      { kind: '스킬', status: '결정됨', choice: 1, created: '2026-11-23T18:34' },
      { kind: '스킬', status: '결정됨', choice: 2, created: '2026-11-23T18:35' },
      { kind: '스킬', status: '결정됨', choice: 3, created: '2026-11-23T18:36' },   // 버린다
      { kind: '스킬', status: '대기', choice: null, created: '2026-11-24T08:00' },
      { kind: '스킬', status: '결정됨', choice: 1, created: '2026-11-18T15:00' },
      { kind: '기억', status: '결정됨', choice: 1, created: '2026-11-24T08:00' },   // 다른 종류
    ],
  });
  const by = Object.fromEntries(m.map((x) => [x.name, [x.current, x.prev]]));
  assert.deepEqual(by['이번 주 끝낸 일'], [2, 0]);   // 지난 주 11/20(금)은 "같은 때(11/19 목 10시)"보다 뒤라 빠진다
  assert.deepEqual(by['일정 처리'], [1, 2]);
  assert.deepEqual(by['스킬 반영'], [2, 1]);
  assert.ok(m.every((x) => x.auto && x.hint));
});
