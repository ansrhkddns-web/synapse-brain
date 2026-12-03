// 가짜 실행 파일 (node 스크립트): 인자와 stdin을 FAKE_OUT 파일에 적고, FAKE_FIXTURE 표본을 줄마다 내보낸다.
//   FAKE_MODE=hang: 한 줄 내고 멈춘다 · FAKE_MODE=silent: 아무 줄도 없이 멈춘다 · FAKE_EXIT=n: 그 끝 코드로 끝낸다
import fs from 'node:fs';
const args = process.argv.slice(2);
let stdin = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => { stdin += d; });
process.stdin.on('end', () => {
  if (process.env.FAKE_OUT) fs.writeFileSync(process.env.FAKE_OUT, JSON.stringify({ args, stdin, cwd: process.cwd(), env: { BRAIN_TASK: process.env.BRAIN_TASK ?? null } }));
  const mode = process.env.FAKE_MODE ?? '';
  if (mode === 'silent') { setInterval(() => {}, 1000); return; }
  const lines = process.env.FAKE_FIXTURE ? fs.readFileSync(process.env.FAKE_FIXTURE, 'utf8').split('\n').filter(Boolean) : [];
  if (mode === 'hang') { process.stdout.write(`${lines[0] ?? '{}'}\n`); setInterval(() => {}, 1000); return; }
  for (const l of lines) process.stdout.write(`${l}\n`);
  process.exitCode = Number(process.env.FAKE_EXIT ?? 0);
});
