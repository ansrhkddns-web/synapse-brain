import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classify, makeRules, parseTranscript, readPrograms } from '../lib/activity.mjs';

const rules = makeRules({
  depts: [
    { name: '영상편집부', workdir: 'C:\\Work\\영상편집' },
    { name: '개발부', workdir: 'C:\\Work', match: ['C:\\Work\\brain\\app'] },
    { name: '자원관리부', workdir: 'C:\\Work' },
    { name: '번역부', workdir: 'C:\\Work\\일본어 영상번역' },
  ],
  units: [
    { dept: '영상편집부', name: '영화리뷰', workdir: 'C:\\Work\\영상편집\\3. Work\\cache\\영화리뷰' },
    { dept: '영상편집부', name: '몬티', match: ['\\episodes\\E2'] },
    { dept: '번역부', name: 'JAV 제목번역', workdir: 'E:\\Work\\javManager' },
  ],
  processes: [{ id: '영화리뷰-제작', dept: '영상편집부', unit: '영화리뷰', workdir: 'C:\\Work\\영상편집\\3. Work\\cache\\영화리뷰\\carnival_of_souls' }],
});

test('경로로 부서·하위 항목·공정을 가린다 (구체적인 규칙이 이기고, 함께 쓰는 workdir은 무시)', () => {
  assert.deepEqual(classify(rules, ['C:\\Work', 'C:/Work/영상편집/3. Work/cache/영화리뷰/x/sheet.png']), { dept: '영상편집부', unit: '영화리뷰', proc: null });
  assert.deepEqual(classify(rules, ['C:\\Work\\영상편집\\3. Work\\cache\\영화리뷰\\carnival_of_souls\\tts']), { dept: '영상편집부', unit: '영화리뷰', proc: '영화리뷰-제작' });
  assert.equal(classify(rules, ['C:\\Work\\영상편집\\tools\\s3-studio\\episodes\\E284.js']).unit, '몬티');
  assert.equal(classify(rules, ['C:\\Work\\brain\\app\\lib\\x.mjs']).dept, '개발부');
  assert.equal(classify(rules, ['C:\\Work', 'C:\\Windows']).dept, null);
});

const rec = (o) => JSON.stringify(o);
test('대화 기록: 제목·지금 도구·경로·작업 언급, 턴이 끝났는지', () => {
  const base = { cwd: 'C:\\Work', sessionId: 's1' };
  const lines = [
    rec({ ...base, type: 'user', timestamp: '2026-11-01T00:30:00Z', message: { role: 'user', content: '<system-reminder>x</system-reminder>W-261101-004 영화 렌더 이어서' } }),
    rec({ ...base, type: 'assistant', timestamp: '2026-11-01T00:30:05Z', message: { content: [{ type: 'tool_use', name: 'Read', input: { file_path: 'C:\\Work\\영상편집\\3. Work\\cache\\영화리뷰\\a\\sheet.png' } }] } }),
    rec({ type: 'custom-title', customTitle: '- 스토리뷰 (몬티3)', sessionId: 's1' }),
  ];
  const a = parseTranscript(lines.join('\n'));
  assert.equal(a.title, '스토리뷰 (몬티3)');
  assert.equal(a.prompt, 'W-261101-004 영화 렌더 이어서');
  assert.deepEqual(a.tool, { name: 'Read', arg: 'sheet.png' });
  assert.equal(a.ended, false);
  assert.deepEqual(a.taskRefs, ['W-261101-004']);
  assert.ok(a.paths.some((p) => p.endsWith('sheet.png')));
  const b = parseTranscript([...lines, rec({ ...base, type: 'assistant', timestamp: '2026-11-01T00:31:00Z', message: { stop_reason: 'end_turn', content: [{ type: 'text', text: '끝났어요' }] } }), rec({ type: 'system', subtype: 'stop_hook_summary' })].join('\n'));
  assert.equal(b.ended, true);
  assert.equal(b.text, '끝났어요');
});

test('프로그램: 세션 아래 것은 세션에, 경로 없는 node는 자식 자리를 따르고, 두뇌 서버 아래는 뺀다', () => {
  const p = (pid, ppid, name, cmd, cpu = 0, gpu = 0) => ({ pid, ppid, name, cmd, cpu, gpu, mem: 0, vram: 0 });
  const sample = {
    procs: [
      p(10, 1, 'claude.exe', 'claude.exe --output-format stream-json --resume=0a5b6c7d-1111-2222-3333-444455556666'),
      p(11, 10, 'powershell.exe', null),
      p(12, 11, 'ffmpeg.exe', 'ffmpeg -i "C:\\Work\\영상편집\\3. Work\\cache\\영화리뷰\\a\\in.mp4" out.mp4', 400),
      p(20, 2, 'node.exe', '"C:\\Program Files\\nodejs\\node.exe" --no-warnings server\\index.mjs', 40),
      p(21, 20, 'ollama.exe', '"E:\\Work\\javManager\\tool\\translate\\ollama\\ollama.exe" serve', 0, 90),
      p(30, 3, 'node.exe', 'node server.mjs'),
      p(31, 30, 'python.exe', 'python C:\\Work\\영상편집\\x.py', 200),
      p(40, 4, 'python.exe', 'python C:\\tmp\\idle.py', 1),
    ],
  };
  const r = readPrograms(sample, { rules, serverPid: 30, cores: 4, ramTotal: 100 });
  const by = Object.fromEntries(r.programs.map((g) => [g.name, g]));
  assert.equal(by.ffmpeg.session, '0a5b6c7d-1111-2222-3333-444455556666');
  assert.equal(by.ffmpeg.unit, '영화리뷰');
  assert.equal(by.ffmpeg.cpu, 100);
  assert.equal(by.node.unit, 'JAV 제목번역');     // 자식 ollama 자리를 따름
  assert.equal(by.node.gpu, 90);                  // ollama는 node 묶음 안에서 센다
  assert.equal(r.programs.length, 2);             // 두뇌 서버 아래 python·조용한 미분류 python은 빠짐
  assert.equal(r.sessionShare('0a5b6c7d-1111-2222-3333-444455556666').cpu, 100);
});

test('활동 집계: 훅이 캐시를 버려도 4초 안에는 기록 폴더를 다시 읽지 않고, 4초 뒤에는 새 기록이 보인다', async () => {
  const { createActivity } = await import('../lib/activity.mjs');
  const fs = await import('node:fs'); const os = await import('node:os'); const path = await import('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-act-'));
  const proj = path.join(dir, 'D--x'); fs.mkdirSync(proj);
  const line = (sid) => JSON.stringify({ type: 'user', sessionId: sid, cwd: 'D:\\x', timestamp: new Date().toISOString(), message: { role: 'user', content: '안녕' } });
  fs.writeFileSync(path.join(proj, 'a1.jsonl'), line('a1') + '\n');
  let off = 0;
  const store = { listTasks: () => [], depts: () => [], units: () => [], processes: () => [] };
  const act = createActivity({ store, monitor: null, projectsDir: dir, now: () => Date.now() + off });
  assert.deepEqual(act.snapshot().sessions.map((s) => s.id), ['a1']);
  fs.writeFileSync(path.join(proj, 'b2.jsonl'), line('b2') + '\n');
  act.invalidate();                                   // 훅 사건
  assert.deepEqual(act.snapshot().sessions.map((s) => s.id), ['a1']);
  off = 5000;
  // 4초가 지나면 묵은 결과로 바로 답하고 뒤에서 다시 읽는다 → 다 읽은 뒤엔 새 기록이 보인다
  assert.deepEqual(act.snapshot().sessions.map((s) => s.id), ['a1']);
  await act.whenFresh();
  assert.deepEqual(act.snapshot().sessions.map((s) => s.id).sort(), ['a1', 'b2']);
});

test('활동 집계: 같은 세션 기록이 두 폴더에 있으면 하나로', async () => {
  const { createActivity } = await import('../lib/activity.mjs');
  const fs = await import('node:fs'); const os = await import('node:os'); const path = await import('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-act2-'));
  const line = JSON.stringify({ type: 'user', sessionId: 's1', cwd: 'D:\\x', timestamp: new Date().toISOString(), message: { role: 'user', content: '안녕' } });
  for (const p of ['C--old', 'D--new']) { fs.mkdirSync(path.join(dir, p)); fs.writeFileSync(path.join(dir, p, 's1.jsonl'), line + '\n'); }
  const store = { listTasks: () => [], depts: () => [], units: () => [], processes: () => [] };
  const act = createActivity({ store, monitor: null, projectsDir: dir });
  assert.deepEqual(act.snapshot().sessions.map((s) => s.id), ['s1']);
});

test('말로 가리기: 띄어쓰기는 보지 않고, 한글 두 글자 낱말도 쓴다', async () => {
  const { byText } = await import('../lib/activity.mjs');
  const rules = makeRules({
    depts: [{ name: '개발실', match: ['craft anything', '프로그램'] }, { name: '영상실', match: ['뮤직 비디오', '뮤비'] }, { name: '기획실', match: ['기획서'] }],
    units: [{ name: '신작게임', dept: '기획실', match: ['신작 게임'] }],
  });
  assert.equal(byText(rules, 'CraftAnything 설치 및 준비').dept, '개발실');
  assert.equal(byText(rules, '스켈레톤 DJ 뮤직비디오').dept, '영상실');
  assert.equal(byText(rules, '새 뮤비 만들자').dept, '영상실');
  assert.equal(byText(rules, '이중 영상 비교 프로그램').dept, '개발실');
  // 더 좁은 자리(하위)가 이긴다
  assert.deepEqual([byText(rules, '신작게임 기획서 고쳐줘').dept, byText(rules, '신작게임 기획서 고쳐줘').unit], ['기획실', '신작게임']);
  assert.equal(byText(rules, '오늘 날씨').dept, null);
});
