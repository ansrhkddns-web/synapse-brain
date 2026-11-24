import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { activeMinutes, buildCore, buildView, correctedTimeline, deriveTask, eventKind, streakOf } from '../lib/dash.mjs';
import { createTokenLog } from '../lib/tokenlog.mjs';

const task = (id, { created, updated = created, status = '완료', dept = '기획실', unit = null, tags = [], log = [], title = id } = {}) => ({
  rel: `작업/${id}.md`, name: id,
  data: { type: '작업', id, title, dept, unit, status, created, updated, tags },
  body: `## 지시\n\nx\n\n## 진행 로그\n\n${log.join('\n')}\n\n## 결과\n\n`,
});
const NOW = new Date('2026-11-24T10:00');   // 화요일

test('대시보드: 사건 종류', () => {
  assert.equal(eventKind('사람: 위키 고쳐줘', false), 'say');
  assert.equal(eventKind('사용자: 계속 진행', false), 'say');
  assert.equal(eventKind('사람: The app was quit while you were working', false), null);
  assert.equal(eventKind('턴 끝 · 답 x → 자동 완료', false), 'turn');
  assert.equal(eventKind('코덱스 턴 끝 → 자동 완료', false), 'codexTurn');
  assert.equal(eventKind('코덱스 호출 10:02 · ui · 그려줘 #abc', false), 'codex');
  assert.equal(eventKind('호출 10:02 · ui · 그려줘 #abc', true), 'codex');
  assert.equal(eventKind('작업 생성', true), null);
  assert.equal(eventKind('배정 → 기획실', false), null);
});

test('대시보드: 끝낸 때는 마지막 사건 시각, 날짜는 넘어가면 다음 날, 코덱스 묶음은 태그 날짜', () => {
  const t = deriveTask(task('W-1', { created: '2026-11-20T23:00', updated: '2026-11-24T08:20', log: ['- 23:00 작업 생성', '- 23:05 사람: 시작', '- 23:40 턴 끝', '- 00:10 사람: 이어서', '- 00:30 턴 끝'] }));
  assert.equal(t.says, 2);
  assert.equal(t.turns, 2);
  assert.equal(t.doneAt, '2026-11-21T00:30');           // updated(11/24 일괄 정리)가 아니라 마지막 사건
  assert.equal(t.spanMin, 90);
  const b = deriveTask(task('W-2', { created: '2026-11-24T08:34', tags: ['코덱스', '코덱스호출', 'cxg-261119'], log: ['- 08:34 작업 생성', '- 17:28 호출 17:28 · ui · 그려줘 #1', '- 17:30 호출 17:30 · ui · 또 #2'] }));
  assert.equal(b.bundle, true);
  assert.equal(b.codexCalls, 2);
  assert.deepEqual(b.events.map((e) => e.at), ['2026-11-19T17:28', '2026-11-19T17:30']);
});

test('대시보드: 가동 시간은 15분 안의 사건을 이어 한 번만 센다', () => {
  assert.equal(activeMinutes([]), 0);
  assert.equal(activeMinutes(['2026-11-24T09:00']), 1);
  assert.equal(activeMinutes(['2026-11-24T09:00', '2026-11-24T09:10', '2026-11-24T09:25']), 25);
  assert.equal(activeMinutes(['2026-11-24T09:00', '2026-11-24T09:10', '2026-11-24T10:00', '2026-11-24T10:30']), 10 + 1 + 1);
  // 두 세션이 겹쳐도 한 번
  assert.equal(activeMinutes(['2026-11-24T09:00', '2026-11-24T09:05', '2026-11-24T09:02', '2026-11-24T09:10']), 10);
});

test('대시보드: 스트릭 — 쉰 주말은 건너뛰고, 평일을 쉬면 새로, 오늘 아직이면 어제까지', () => {
  // 달력: 11/17 월 … 11/20 금, 11/21 토, 11/22 일, 11/23 월, 11/24 화
  const w = new Set(['2026-11-17', '2026-11-18', '2026-11-19', '2026-11-20', '2026-11-21', '2026-11-23', '2026-11-24']);
  // 일한 토요일은 +1, 쉰 일요일은 건너뜀 → 7일
  assert.equal(streakOf(w, '2026-11-24', '2026-11-17').current, 7);
  // 오늘(11/25) 아직 안 했으면 어제까지 이어진 것을 보인다
  const s = streakOf(w, '2026-11-25', '2026-11-17');
  assert.equal(s.current, 7);
  assert.equal(s.todayCounted, false);
  // 평일(11/20 금) 하루 쉬면 새로: 24·23·(일 건너뜀)·21 → 3
  const w2 = new Set(['2026-11-17', '2026-11-18', '2026-11-19', '2026-11-21', '2026-11-23', '2026-11-24']);
  assert.equal(streakOf(w2, '2026-11-24', '2026-11-17').current, 3);
  assert.equal(streakOf(w2, '2026-11-24', '2026-11-17').best, 3);
  // 월요일을 쉬면 새로
  assert.equal(streakOf(new Set(['2026-11-20', '2026-11-24']), '2026-11-24', '2026-11-17').current, 1);
});

test('대시보드: 빈 보관함도 오류 없이 빈 값', () => {
  const v = buildView(buildCore([]), {}, { range: 'week', now: NOW });
  assert.equal(v.totals.done.value, 0);
  assert.equal(v.days.length, 1);
  assert.deepEqual(v.records, []);
  assert.equal(v.how.median, null);
  assert.equal(v.ahead.counts.due, 0);
  assert.equal(v.streak.current, 0);
  for (const r of ['today', 'week', '30d', 'all']) assert.ok(buildView(buildCore([]), {}, { range: r, now: NOW }).totals);
});

test('대시보드: 기간 합계·직전 기간·부서 거르기·묶음 제외·틀 제외', () => {
  const files = [
    task('W-a', { created: '2026-11-24T08:00', log: ['- 08:00 작업 생성', '- 08:01 사람: 하나', '- 08:10 턴 끝'] }),
    task('W-b', { created: '2026-11-17T08:00', dept: '개발실', log: ['- 08:00 사람: 지난 주', '- 08:30 턴 끝'] }),
    task('W-c', { created: '2026-11-24T09:00', status: '실행중', log: ['- 09:00 사람: 열린 일'] }),
    task('W-x', { created: '2026-11-24T09:00', tags: ['코덱스호출', 'cxg-261124'], log: ['- 09:00 호출 09:00 · a · b #1'] }),
    { ...task('W-YYMMDD-NNN', { created: '2026-01-01T00:00' }), rel: '템플릿/작업.md' },
    { rel: '기억/검수-2026-11-24.md', name: '검수-2026-11-24', data: { type: '검수판정', date: '2026-11-24' }, body: '## 기록\n- 08:20 **완료** [[W-a]] x\n- 08:21 **다시 열기** [[W-c]] y\n' },
  ];
  const core = buildCore(files);
  assert.equal(core.tasks.find((t) => t.id === 'W-YYMMDD-NNN'), undefined);
  const v = buildView(core, {}, { range: 'week', now: NOW });
  assert.equal(v.meta.firstDay, '2026-11-17');
  assert.equal(v.totals.done.value, 1);         // W-a (W-x 묶음은 빠짐)
  assert.equal(v.totals.done.prev, 1);          // 지난 주 같은 때까지: W-b
  assert.equal(v.totals.says.value, 2);
  assert.equal(v.totals.codex.value, 1);
  assert.deepEqual(v.how.verdicts, { 완료: 1, 다시: 1, 취소: 0 });
  assert.equal(v.ahead.counts.open, 1);
  assert.ok(v.ledger.some((l) => l.id === 'W-c') && v.ledger.some((l) => l.id === 'W-a'));
  assert.ok(!v.ledger.some((l) => l.id === 'W-x'));
  const dv = buildView(core, {}, { range: 'all', dept: '개발실', now: NOW });
  assert.equal(dv.totals.done.value, 1);
  assert.equal(dv.totals.says.value, 1);
  assert.equal(dv.how.verdicts, null);
});

test('대시보드: 해야 할 일은 처리한 것을 빼고 마감 순, 지난 것은 지남 칸', () => {
  const extras = {
    feed: { date: '2026-11-24', items: [
      { id: 'a', source: 'Asana', title: '내일 마감', due: '2026-11-25' },
      { id: 'b', source: '슬랙', title: '지난 것', due: '2026-11-20' },
      { id: 'c', source: '지시방', title: '날짜 없음', due: null },
      { id: 'd', source: 'Asana', title: '이미 처리', due: '2026-11-24' },
      { id: 'e', source: 'Asana', title: '끝 표시', due: '2026-11-24', done: true },
    ] },
    cleared: [{ key: 'd', at: '2026-11-24T09:00', by: '사람' }],
  };
  const v = buildView(buildCore([]), extras, { range: 'week', now: NOW });
  assert.equal(v.ahead.counts.due, 3);
  assert.deepEqual(v.ahead.items.map((x) => x.id), ['b', 'a', 'c']);
  assert.equal(v.ahead.items[0].dday, -4);
  const n = Object.fromEntries(v.ahead.buckets.map((b) => [b.label, b.n]));
  assert.equal(n['지남'], 1);
  assert.equal(n['내일'], 1);
  assert.equal(n['날짜 없음'], 1);
  assert.equal(v.totals.schedDone.value, 1);
});

test('토큰 일별 기록: 같은 날 줄어드는 값은 쓰지 않고, 세는 중 값은 완성 값을 덮지 않는다', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-tok-'));
  const file = path.join(dir, 'data', 'tokens-daily.json');
  let snap = { today: { total: 100, calls: 3 }, models: [{ model: 'opus', total: 100, calls: 3 }], sessions: [{}], partial: false };
  const log = createTokenLog({ file, snapshot: () => snap, now: () => NOW });
  assert.equal((await log.save()).saved, true);
  snap = { ...snap, today: { total: 40, calls: 1 } };
  assert.equal((await log.save()).saved, false);
  snap = { ...snap, today: { total: 150, calls: 5 }, partial: true };
  assert.equal((await log.save()).saved, false);
  snap = { ...snap, partial: false };
  assert.equal((await log.save()).saved, true);
  const again = createTokenLog({ file, snapshot: () => snap, now: () => NOW });
  const r = await again.read();
  assert.equal(r.since, '2026-11-24');
  assert.equal(r.days[0].total, 150);
  assert.equal(r.days[0].models.opus.calls, 3);
});

test('대시보드 2차: 하루 리듬·열린 일의 나이·깔때기·일정 소화', () => {
  const files = [
    // 11/24(화) 6·7·8시에 지시 몰림 (지금 = 10시)
    task('W-r', { created: '2026-11-24T01:00', status: '실행중', log: ['- 01:00 사람: e', '- 06:00 사람: a', '- 06:30 사람: b', '- 07:10 사람: c', '- 08:20 사람: d'] }),
    task('W-old', { created: '2026-11-10T09:00', status: '결정대기', log: ['- 09:00 작업 생성'] }),
    task('W-mid', { created: '2026-11-21T09:00', status: '검수', log: ['- 09:00 작업 생성'] }),
    { rel: '결정/D-1.md', name: 'D-1', data: { type: '결정', id: 'D-1', kind: '스킬', status: '결정됨', choice: 1, created: '2026-11-23T10:00' }, body: '' },
    { rel: '결정/D-2.md', name: 'D-2', data: { type: '결정', id: 'D-2', kind: '스킬', status: '결정됨', choice: 3, created: '2026-11-23T10:00' }, body: '' },
    { rel: '기억/배움-2026-11-23.md', name: '배움-2026-11-23', data: { type: '배움', date: '2026-11-23' }, body: '## 기록\n- 10:00 a\n- 10:01 b\n- 10:02 c\n' },
    { rel: '기억/카드/K-1.md', name: 'K-1', data: { type: '기억카드', id: 'K-1', status: '사용' }, body: '' },
  ];
  const extras = {
    learnState: { items: { a: { status: '스킬' }, b: { status: '버림' } } },
    skills: 15,
    feedHistory: [
      { date: '2026-11-20', items: [{ id: 'x', title: 'X' }, { id: 'y', title: 'Y' }, { id: 'z', title: 'Z' }] },
      { date: '2026-11-21', items: [{ id: 'x', title: 'X' }, { id: 'z', title: 'Z', done: true }] },   // y 사라짐, z 끝 표시
      { date: '2026-11-24', items: [{ id: 'x', title: 'X' }, { id: 'w', title: 'W' }] },
    ],
    cleared: [{ key: 'x', at: '2026-11-24T09:00' }],
  };
  const v = buildView(buildCore(files), extras, { range: 'week', now: NOW });
  // 리듬: 화요일(1) 6~9시 4번
  assert.deepEqual(v.rhythm.busiest, { dow: 1, from: 6, to: 9, n: 4 });
  assert.equal(v.rhythm.total, 5);
  assert.equal(v.rhythm.byHour[6], 2);
  // 나이: 오늘 1 · 1~3일 1(11/21) · 8일 이상 1(11/10)
  assert.deepEqual(v.aging.buckets.map((b) => b.n), [1, 1, 0, 1]);
  assert.equal(v.aging.oldest[0].id, 'W-old');
  assert.equal(v.aging.oldest[0].age, 14);
  // 깔때기
  assert.deepEqual(v.funnel.stages.map((s) => s.n), [3, 1, 1, 15]);
  assert.equal(v.funnel.dropped, 1);
  assert.equal(v.funnel.cards, 1);
  // 일정 소화: 들어옴 x·y·z(11/20) w(11/24) / 끝 y·z(11/21) x(11/24 카드) → 남은 것 w 하나
  assert.equal(v.intake.totalIn, 4);
  assert.equal(v.intake.totalOut, 3);
  assert.equal(v.intake.cleared, 1);
  assert.equal(v.intake.backlog, 1);
  const by = Object.fromEntries(v.intake.days.map((x) => [x.d, [x.in, x.out]]));
  assert.deepEqual(by['2026-11-20'], [3, 0]);
  assert.deepEqual(by['2026-11-21'], [0, 2]);
  assert.deepEqual(by['2026-11-24'], [1, 1]);
  // 부서로 거르면 깔때기·일정 소화는 없다
  const d = buildView(buildCore(files), extras, { range: 'week', dept: '기획실', now: NOW });
  assert.equal(d.funnel, null);
  assert.equal(d.intake, null);
});

test('사건 장부: 쓴 줄마다 정확한 날짜를 남기고, 대시보드는 장부 날짜를 쓴다', async () => {
  const { createEventLog, lineHash } = await import('../lib/eventlog.mjs');
  const { createStore } = await import('../lib/store.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-ev-'));
  const log = createEventLog({ dir });
  // 11/20 23:00에 만든 작업에 11/24(나흘 뒤) 09:00에 이어 쓴 줄 — 진행 로그만 보면 시각이 거꾸로 가지 않아 11/20로 추정된다
  const f = task('W-ev', { created: '2026-11-20T08:00', updated: '2026-11-24T09:05', status: '실행중', log: ['- 08:00 작업 생성', '- 08:10 사람: 시작', '- 09:00 사람: 나흘 뒤 이어서', '- 09:05 턴 끝'] });
  await log.append({ at: new Date('2026-11-20T08:10:12'), task: 'W-ev', hm: '08:10', text: '사람: 시작' });
  await log.append({ at: new Date('2026-11-24T09:00:30'), task: 'W-ev', hm: '09:00', text: '사람: 나흘 뒤 이어서' });
  await log.append({ at: new Date('2026-11-24T09:05:01'), task: 'W-ev', hm: '09:05', text: '턴 끝' });
  await log.append({ at: new Date('2026-11-24T09:06:00'), task: 'W-other', hm: '09:06', text: '사람: 남의 것' });
  const { byTask, rows, since } = await log.read();
  assert.equal(rows, 4);
  assert.equal(since, '2026-11-20');
  assert.equal(byTask.get('W-ev')[0].h, lineHash('사람: 시작'));
  // 장부 없이: 9:00 줄이 11/20으로 추정
  const est = deriveTask(f);
  assert.deepEqual(est.events.filter((e) => e.kind === 'say').map((e) => [e.at, e.exact]), [['2026-11-20T08:10', false], ['2026-11-20T09:00', false]]);
  // 장부로: 정확
  const ok = deriveTask(f, byTask.get('W-ev'));
  assert.deepEqual(ok.events.filter((e) => e.kind === 'say').map((e) => [e.at, e.exact]), [['2026-11-20T08:10', true], ['2026-11-24T09:00', true]]);
  const v = buildView(buildCore([f], new Map(), byTask), {}, { range: 'week', now: NOW });
  assert.equal(v.totals.says.value, 1);           // 이번 주(11/23~)에 든 지시는 9:00 한 줄
  assert.equal(v.meta.dateInference, '정확');
  // 같은 시각·같은 말이 두 번이면 순서대로 짝짓는다
  const g = task('W-dup', { created: '2026-11-23T10:00', updated: '2026-11-24T10:00', log: ['- 10:00 사람: 계속', '- 10:00 사람: 계속'] });
  const dup = deriveTask(g, [{ t: '2026-11-23T10:00:05', hm: '10:00', h: lineHash('사람: 계속') }, { t: '2026-11-24T10:00:09', hm: '10:00', h: lineHash('사람: 계속') }]);
  assert.deepEqual(dup.events.map((e) => e.at), ['2026-11-23T10:00', '2026-11-24T10:00']);
  // store.appendLog가 장부에 남긴다
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-evv-'));
  fs.mkdirSync(path.join(root, '부서', '기획실'), { recursive: true });
  fs.writeFileSync(path.join(root, '부서', '기획실', '규칙.md'), '---\ntype: 부서\nname: 기획실\n---\n# 기획실\n');
  fs.mkdirSync(path.join(root, '작업'));
  const seen = [];
  const store = createStore(root, { now: () => new Date('2026-11-24T11:22:33'), onLog: (id, x) => seen.push([id, x.hm, x.text, x.at.getDate()]) });
  const id = await store.createTask({ dept: '기획실', title: 't', instruction: 'x' });
  await store.appendLog(id, '사람: 여러\n줄');
  assert.deepEqual(seen, [[id, '11:22', '사람: 여러 줄', 24]]);
});

test('주간 마감 카드: 금요일 18시부터 일요일까지 저절로, 이번 주 깬 기록과 가장 많이 한 일', () => {
  // 지난 주 7일 이상 일한 기록(하루 지시 2번) + 이번 주 월요일(11/23)에 지시 5번
  const files = [];
  for (let i = 0; i < 8; i++) {
    const d = `2026-11-${String(13 + i).padStart(2, '0')}`;
    files.push(task(`W-p${i}`, { created: `${d}T09:00`, updated: `${d}T09:30`, dept: '개발실', log: ['- 09:00 사람: a', '- 09:10 사람: b', '- 09:30 턴 끝'] }));
  }
  files.push(task('W-big', { created: '2026-11-23T09:00', updated: '2026-11-23T12:00', dept: '기획실', unit: '신작게임', log: ['- 09:00 사람: 1', '- 09:30 사람: 2', '- 10:00 사람: 3', '- 11:00 사람: 4', '- 12:00 사람: 5', '- 12:01 턴 끝'] }));
  const fri = new Date('2026-11-27T18:30'), thu = new Date('2026-11-26T10:00'), sun = new Date('2026-11-29T22:00');
  const w = buildView(buildCore(files), {}, { range: 'today', now: fri }).weekly;
  assert.equal(w.auto, true);
  assert.equal(buildView(buildCore(files), {}, { range: 'week', now: thu }).weekly.auto, false);
  assert.equal(buildView(buildCore(files), {}, { range: 'week', now: sun }).weekly.auto, true);
  assert.equal(w.from, '2026-11-23');
  assert.equal(w.done.value, 1);
  assert.equal(w.says.value, 5);
  assert.equal(w.says.prev, 10);        // 지난 주(11/16~22) 중 기록 있는 11/16~20 5일 × 2
  assert.deepEqual(w.topDept, { name: '기획실', n: 1 });
  assert.deepEqual(w.topUnit, { name: '기획실 / 신작게임', n: 1 });
  assert.equal(w.longest.id, 'W-big');
  assert.ok(w.broken.some((b) => b.key === 'says' && b.value === 5 && b.prev === 2));
  assert.equal(w.days.length, 7);
  assert.equal(w.days[0].worked, true);
  assert.equal(w.worked.weekdays, 1);
});

test('기록 화면 날짜: 코덱스 묶음은 태그 날짜, 추정은 updated를 넘지 않고, 장부가 있으면 장부 날짜', async () => {
  const { lineHash } = await import('../lib/eventlog.mjs');
  // 11/24 08:34에 합쳐 만든 묶음 — 줄 시각이 거꾸로 가 추정만 하면 11/25로 밀린다(「오늘 흐름」이 0으로 보이던 까닭)
  const bundle = task('W-b', { created: '2026-11-24T08:34', updated: '2026-11-24T08:34', tags: ['코덱스', '코덱스호출', 'cxg-261119'], log: ['- 08:34 작업 생성', '- 17:28 호출 17:28 · ui · a #1', '- 09:00 호출 09:00 · ui · b #2'] });
  const plain = task('W-p', { created: '2026-11-20T22:00', updated: '2026-11-21T01:00', status: '실행중', log: ['- 22:00 사람: 밤', '- 01:00 턴 끝', '- 00:30 사람: 장부 있는 줄'] });
  const ledger = new Map([['W-p', [{ t: '2026-11-24T00:30:00', hm: '00:30', h: lineHash('사람: 장부 있는 줄') }]]]);
  const ev = correctedTimeline([bundle, plain, { ...task('W-YYMMDD-NNN', { created: '2026-01-01T00:00' }), rel: '템플릿/작업.md' }], ledger);
  const at = Object.fromEntries(ev.map((e) => [`${e.task}:${e.text.slice(0, 8)}`, e.at]));
  assert.equal(at['W-b:호출 17:28'], '2026-11-19T17:28');
  assert.equal(at['W-b:호출 09:00'], '2026-11-19T09:00');
  assert.equal(at['W-p:턴 끝'], '2026-11-21T01:00');
  assert.equal(at['W-p:사람: 장부 있'], '2026-11-24T00:30');
  assert.ok(!ev.some((e) => e.task === 'W-YYMMDD-NNN'));
  assert.ok(ev.every((e, i) => i === 0 || ev[i - 1].at >= e.at));   // 최신이 위
});

test('토큰 과거 채우기: 날마다 합계, 같은 응답은 한 번, 기존 값보다 작으면 안 덮음, 서버 기록이 다시 읽음', async () => {
  const { spawnSync } = await import('node:child_process');
  const { fileURLToPath } = await import('node:url');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-bf-'));
  const proj = path.join(root, 'projects', 'C--x'); fs.mkdirSync(proj, { recursive: true });
  const line = (id, ts, input, output, model = 'claude-opus-5-5', sid = 's1') => JSON.stringify({ type: 'assistant', sessionId: sid, timestamp: ts, requestId: 'r', message: { id, model, usage: { input_tokens: input, output_tokens: output, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } });
  fs.writeFileSync(path.join(proj, 'a.jsonl'), [
    line('m1', '2026-11-20T01:00:00Z', 10, 5), line('m1', '2026-11-20T01:00:00Z', 10, 5),   // 같은 응답 두 줄 → 한 번
    line('m2', '2026-11-20T02:00:00Z', 100, 50, 'claude-sonnet-5-5', 's2'),
    line('m3', '2026-11-21T03:00:00Z', 7, 3), JSON.stringify({ type: 'user', message: { content: 'hi' } }),
  ].join('\n') + '\n');
  const out = path.join(root, 'data', 'tokens-daily.json');
  fs.mkdirSync(path.dirname(out));
  fs.writeFileSync(out, JSON.stringify({ version: 1, days: { '2026-11-21': { total: 999, calls: 9 } } }));   // 기존 값이 더 큼
  // 서버 쪽 기록이 먼저 읽어 들고 있다가
  const log = createTokenLog({ file: out, snapshot: () => null });
  assert.equal((await log.read()).days.length, 1);
  const script = fileURLToPath(new URL('../scripts/tokens-backfill.mjs', import.meta.url));
  const r = spawnSync(process.execPath, [script, '--projects', path.join(root, 'projects'), '--out', out, '--until', '2026-11-23'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const data = JSON.parse(fs.readFileSync(out, 'utf8'));
  assert.equal(data.days['2026-11-20'].total, 165);
  assert.equal(data.days['2026-11-20'].calls, 2);
  assert.equal(data.days['2026-11-20'].sessions, 2);
  assert.equal(data.days['2026-11-20'].backfill, true);
  assert.deepEqual(Object.keys(data.days['2026-11-20'].models), ['claude-sonnet-5-5', 'claude-opus-5-5']);
  assert.equal(data.days['2026-11-21'].total, 999);              // 줄이지 않음
  // 스크립트가 쓴 뒤 서버 기록은 다시 읽는다 (옛 내용으로 덮어쓰지 않게)
  const again = await log.read();
  assert.deepEqual(again.days.map((x) => x.d), ['2026-11-20', '2026-11-21']);
  // 미리 보기는 쓰지 않는다
  const before = fs.readFileSync(out, 'utf8');
  const dry = spawnSync(process.execPath, [script, '--projects', path.join(root, 'projects'), '--out', out, '--until', '2026-11-23', '--dry-run'], { encoding: 'utf8' });
  assert.equal(dry.status, 0);
  assert.match(dry.stdout, /미리 보기/);
  assert.equal(fs.readFileSync(out, 'utf8'), before);
});

test('코덱스 리뷰 회귀: 장부 짝·완료일·첫 지시·30일 경계·일정 열쇠·다시 나타난 일정', async () => {
  const { lineHash } = await import('../lib/eventlog.mjs');
  // #8 장부 전 옛 줄과 같은 말이 장부 뒤에 또 있으면, 새 줄만 정확
  const g = task('W-old', { created: '2026-11-20T10:00', updated: '2026-11-24T10:00', log: ['- 10:00 사람: 계속', '- 10:00 사람: 계속'] });
  const ev = deriveTask(g, [{ t: '2026-11-24T10:00:01', hm: '10:00', h: lineHash('사람: 계속') }]).events.filter((e) => e.kind === 'say');
  assert.deepEqual(ev.map((e) => [e.at, e.exact]), [['2026-11-20T10:00', false], ['2026-11-24T10:00', true]]);
  // #11 끝난 뒤 붙은 코덱스 호출은 완료일을 미루지 않고, 호출 줄은 호출한 시각으로
  const c = task('W-c', { created: '2026-11-20T09:00', updated: '2026-11-24T10:00', log: ['- 09:00 사람: a', '- 09:30 턴 끝', '- 10:00 코덱스 호출 09:58 · ui · 그려줘 #1'] });
  const dc = deriveTask(c);
  assert.equal(dc.doneAt, '2026-11-20T09:30');
  assert.equal(dc.events.find((e) => e.kind === 'codex').at, '2026-11-20T09:58');
  const late = deriveTask(task('W-c2', { created: '2026-11-20T23:50', updated: '2026-11-21T00:01', log: ['- 23:50 사람: a', '- 00:01 코덱스 호출 23:59 · x · y #2'] }));
  assert.equal(late.events.find((e) => e.kind === 'codex').at, '2026-11-20T23:59');   // 적힌 때(다음 날 00:01)보다 앞 = 전날 호출
  // #12 바깥 세션은 첫 말(지시 칸)도 지시 1번
  const o = deriveTask(task('W-o', { created: '2026-11-24T09:00', tags: ['바깥세션'], log: ['- 09:00 작업 생성', '- 09:05 턴 끝 → 자동 완료'] }));
  assert.equal(o.says, 1);
  assert.equal(deriveTask(task('W-b', { created: '2026-11-24T09:00', log: ['- 09:00 작업 생성'] })).says, 0);          // 두뇌 작업은 아님
  assert.equal(deriveTask(task('W-b2', { created: '2026-11-24T09:00', log: ['- 09:00 작업 생성'] }), [], true).says, 1);  // 화면에서 시킨 두뇌 작업은 1
  // #16 30일: 경계 자정 사건은 한 기간에만
  const b = task('W-edge', { created: '2026-10-26T00:00', log: ['- 00:00 사람: 경계'] });
  const v30 = buildView(buildCore([b]), {}, { range: '30d', now: NOW });
  assert.equal(v30.totals.says.value + v30.totals.says.prev, 1);
  // #18 링크가 같은 항목은 id가 바뀌어도 처리한 것으로
  const ex = { feed: { date: '2026-11-24', items: [{ id: 'new-id', source: 'Asana', title: 'A', url: 'https://a/1', due: '2026-11-25' }] }, cleared: [{ key: 'old-id', url: 'https://a/1', title: 'A', at: '2026-11-23T09:00' }] };
  assert.equal(buildView(buildCore([]), ex, { range: 'week', now: NOW }).ahead.counts.due, 0);
  // #19 사라졌다가 끝나지 않은 채 돌아온 일정은 다시 남은 양으로
  const back = { feedHistory: [
    { date: '2026-11-20', items: [{ id: 'k', title: 'K' }] },
    { date: '2026-11-21', items: [] },
    { date: '2026-11-24', items: [{ id: 'k', title: 'K' }] },
  ] };
  assert.equal(buildView(buildCore([]), back, { range: 'week', now: NOW }).intake.backlog, 1);
});
