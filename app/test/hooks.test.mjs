import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHooks } from '../lib/hooks.mjs';

const store = {
  root: 'V:\\vault',
  depts: () => [{ name: '영상편집부', workdir: 'C:\\Work\\영상편집' }],
  units: () => [{ dept: '영상편집부', name: '영화리뷰' }],
  processes: () => [{ id: '영화리뷰-제작', dept: '영상편집부', unit: '영화리뷰', workdir: 'C:\\Work\\영상편집\\3. Work\\cache\\영화리뷰' }],
};

test('훅: 상태·문서 알림·멈추기·지시 잇기', () => {
  let t = 1_000_000;
  const h = createHooks({ store, now: () => t });
  const id = 'abc';
  const cwd = 'C:\\Work\\영상편집\\3. Work\\cache\\영화리뷰\\carnival';

  // 시작: 그 폴더의 부서·하위·공정 문서를 알려 준다
  const start = h.handle({ session_id: id, hook_event_name: 'SessionStart', cwd, source: 'startup' });
  assert.match(start.hookSpecificOutput.additionalContext, /영상편집부 \/ 영화리뷰 \/ 공정 영화리뷰-제작/);
  assert.match(start.hookSpecificOutput.additionalContext, /공정\\영화리뷰-제작\.md/);
  assert.equal(h.get(id).state, '쉬는중');

  // 일하는 중 → 지시를 넣으면 Stop에서 턴을 끝내지 않고 그 지시로 이어 간다
  assert.equal(h.handle({ session_id: id, hook_event_name: 'UserPromptSubmit', prompt: '대본 써 줘' }), null);
  assert.equal(h.handle({ session_id: id, hook_event_name: 'PreToolUse', tool_name: 'Write', tool_input: { file_path: `${cwd}\\대본.md` } }), null);
  assert.equal(h.get(id).state, '작업중');
  assert.equal(h.control(id, { message: '나레이션도 이어서' }).ok, true);
  const stop = h.handle({ session_id: id, hook_event_name: 'Stop' });
  assert.equal(stop.decision, 'block');
  assert.match(stop.reason, /나레이션도 이어서/);
  assert.equal(h.get(id).state, '작업중');
  // 한 번 전한 지시는 다시 보내지 않는다
  assert.equal(h.handle({ session_id: id, hook_event_name: 'Stop' }), null);
  assert.equal(h.get(id).state, '쉬는중');

  // 쉬는 중에 넣은 지시는 다음 사람 말에 붙는다
  h.control(id, { message: '썸네일 먼저' });
  const up = h.handle({ session_id: id, hook_event_name: 'UserPromptSubmit', prompt: '계속' });
  assert.match(up.hookSpecificOutput.additionalContext, /썸네일 먼저/);

  // 멈추기: 다음 도구 전에 continue:false
  h.control(id, { stop: true });
  const pre = h.handle({ session_id: id, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'ffmpeg -i a.mp4' } });
  assert.equal(pre.continue, false);
  assert.equal(pre.hookSpecificOutput.permissionDecision, 'deny');
  assert.equal(h.handle({ session_id: id, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: {} }), null);

  // 권한 알림 → 입력 대기, 끝 → 끝남, 끝난 세션엔 명령 못 함
  h.handle({ session_id: id, hook_event_name: 'Notification', notification_type: 'permission_prompt', message: 'Claude needs your permission to use Bash' });
  assert.equal(h.get(id).state, '입력대기');
  h.handle({ session_id: id, hook_event_name: 'SessionEnd', reason: 'exit' });
  assert.equal(h.get(id).state, '끝남');
  assert.equal(h.control(id, { stop: true }).ok, false);
  assert.equal(h.control('없는세션', { stop: true }).ok, false);
});

test('훅: 지시 전달 상태 접수 → 포함 → 관측, 응답 못 받으면 3분 뒤 다시 싣기, 하나만 취소', () => {
  let t = 2_000_000;
  const h = createHooks({ store, now: () => t });
  const id = 'dlv';
  h.handle({ session_id: id, hook_event_name: 'UserPromptSubmit', prompt: '시작' });
  const r = h.control(id, { message: '계속 진행해' });
  assert.equal(r.message.state, '접수');
  assert.equal(r.when, '이번 턴이 끝나기 전에 전달');
  // 턴 끝 → 훅 응답에 실림(포함), 아직 목록에 남는다
  t += 1000;
  assert.equal(h.handle({ session_id: id, hook_event_name: 'Stop' }).decision, 'block');
  assert.equal(h.get(id).delivery.messages[0].state, '포함');
  // 다음 사건이 오면 관측 → 목록에서 빠지고 최근 전달에 남는다
  t += 1000;
  h.handle({ session_id: id, hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: { file_path: 'a.md' } });
  assert.equal(h.get(id).delivery.messages.length, 0);
  assert.equal(h.get(id).delivery.recent.at(-1).state, '관측');
  assert.equal(h.get(id).now, '파일 읽는 중 · a.md');

  // 포함했는데 3분 넘게 아무 사건이 없으면(훅이 응답을 못 받음) 접수로 돌아가 다시 실린다
  h.control(id, { message: '한국어로' });
  t += 1000;
  h.handle({ session_id: id, hook_event_name: 'Stop' });
  t += 4 * 60_000;
  assert.equal(h.get(id).delivery.messages[0].state, '접수');
  const again = h.handle({ session_id: id, hook_event_name: 'Stop' });
  assert.match(again.reason, /\(다시 보냄\) 한국어로/);

  // 쉬는 세션 안내, 하나만 취소, 턴 끝 답 열쇠
  t += 1000;
  h.handle({ session_id: id, hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: {} });
  h.handle({ session_id: id, hook_event_name: 'Stop', last_assistant_message: '끝났습니다' });
  assert.equal(h.get(id).lastText, '끝났습니다');
  assert.ok(h.get(id).lastAnswer);
  const a = h.control(id, { message: '하나' }).message;
  h.control(id, { message: '둘' });
  assert.match(h.get(id).delivery.when, /쉬는 중/);
  h.cancel(id, a.id);
  assert.deepEqual(h.get(id).delivery.messages.map((m) => m.text), ['둘']);
});

test('훅: 기억 카드는 자리에 맞는 것만 한 번씩, 고친 문서는 사람 말마다 알린다', () => {
  const cards = [
    { id: 'K-3', rule: '모두 지킬 규칙', dept: null, unit: null, status: '사용' },
    { id: 'K-2', rule: '같은 주제 문서가 여럿이면 먼저 확인', dept: '영상편집부', unit: '영화리뷰', status: '사용' },
    { id: 'K-1', rule: '버린 규칙', dept: null, unit: null, status: '버림' },
    { id: 'K-0', rule: '남의 부서 규칙', dept: '기획실', unit: null, status: '사용' },
  ];
  const h = createHooks({ store: { ...store, listCards: () => cards } });
  const id = 'card1';
  // 임시 폴더에서 시작 → 자리를 못 가려 모두 대상인 카드만
  const start = h.handle({ session_id: id, hook_event_name: 'SessionStart', cwd: 'C:\\Temp\\scratch', source: 'startup' });
  const ctx0 = start.hookSpecificOutput.additionalContext;
  assert.match(ctx0, /모두 지킬 규칙/);
  assert.doesNotMatch(ctx0, /같은 주제|버린 규칙|남의 부서/);
  // 첫 말: 고친 문서가 없으면 아무것도 안 붙인다
  assert.equal(h.handle({ session_id: id, hook_event_name: 'UserPromptSubmit', prompt: '시작' }), null);
  // 영화리뷰 폴더의 문서를 고친다 → 다음 말에 그 자리 카드(처음 한 번)와 고친 문서
  const doc = 'C:\\Work\\영상편집\\영화리뷰\\볼륨초안.md';
  h.handle({ session_id: id, hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: { file_path: 'C:\\Work\\영상편집\\영화리뷰\\허브.md' } });
  h.handle({ session_id: id, hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_input: { file_path: doc } });
  h.handle({ session_id: id, hook_event_name: 'PostToolUse', tool_name: 'Edit', tool_input: { file_path: doc } });
  // 실패한 편집은 "고친 문서"에 넣지 않는다
  const failed = 'C:\\Work\\영상편집\\영화리뷰\\실패.md';
  h.handle({ session_id: id, hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_input: { file_path: failed } });
  h.handle({ session_id: id, hook_event_name: 'PostToolUseFailure', tool_name: 'Edit', tool_input: { file_path: failed } });
  const up = h.handle({ session_id: id, hook_event_name: 'UserPromptSubmit', prompt: '허브 문서 고쳐줘' }).hookSpecificOutput.additionalContext;
  assert.match(up, /같은 주제 문서가 여럿이면 먼저 확인/);
  assert.doesNotMatch(up, /모두 지킬 규칙/);              // 이미 보낸 카드는 다시 안 보낸다
  assert.match(up, /고친 문서: 볼륨초안\.md/);
  assert.doesNotMatch(up, /실패\.md/);                      // 실패한 편집은 넣지 않는다
  assert.doesNotMatch(up, /허브\.md/);                     // 읽기만 한 문서는 넣지 않는다
  assert.match(up, /어느 문서 작업인지 사용자에게 한 번 확인/);
  // 그다음 말: 카드는 없고 고친 문서 줄만
  const up2 = h.handle({ session_id: id, hook_event_name: 'UserPromptSubmit', prompt: '계속' }).hookSpecificOutput.additionalContext;
  assert.doesNotMatch(up2, /기억 카드/);
  assert.match(up2, /볼륨초안\.md/);
});
