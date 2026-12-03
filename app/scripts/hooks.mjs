// 전역 Claude Code 훅 설치·해제 — 이 PC의 모든 Claude Code 세션(데스크톱 앱·터미널)이 사건을 두뇌 서버로 보낸다.
//   node scripts/hooks.mjs install | remove | status
// ~/.claude/settings.json 의 다른 설정은 그대로 두고, hook.mjs를 부르는 항목만 넣고 뺀다. 고치기 전 사본: settings.json.brain-bak
// 알맹이는 lib/hooksetup.mjs (화면의 처음 세팅도 같은 것을 쓴다)
import { createHookSetup, EVENTS } from '../lib/hooksetup.mjs';

const hs = createHookSetup();
const cmd = process.argv[2] ?? 'status';
try {
  if (cmd === 'install') {
    hs.install();
    console.log(`설치함: ${hs.file} — 사건 ${Object.keys(EVENTS).length}종 → ${hs.hook}`);
    console.log('이미 열려 있는 세션은 다음 시작부터(또는 /hooks 다시 읽기 후) 적용된다.');
  } else if (cmd === 'remove') {
    hs.remove();
    console.log(`뺌: ${hs.file}`);
  } else {
    const s = hs.status();
    if (s.error) throw new Error(s.error);
    console.log(s.events.length ? `설치됨 (${s.events.join(', ')})` : '설치 안 됨');
  }
} catch (e) {
  console.error(e.message);
  process.exit(1);
}
