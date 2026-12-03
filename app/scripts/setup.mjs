// 설치판을 이 PC에 맞추기: 문서의 자리표시 {{BRAIN}}(이 프로젝트 폴더)·{{WORK}}(작업 루트)를 실제 경로로 채우고, 빈 보관함 폴더를 만든다.
//   node scripts/setup.mjs [--work <작업 루트>] [--brain <프로젝트 폴더>]
//   작업 루트를 안 주면 프로젝트 폴더의 위 폴더. --brain은 시험용 사본(vault·예시·부서작업이 든 폴더)을 채울 때
// 여러 번 돌려도 된다 (자리표시가 없으면 그대로 둔다). 끝나면 보관함 형식 검사를 돌린다. 알맹이는 lib/setup.mjs의 fillPlaceholders
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const arg = (k) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : null; };
const BRAIN = path.resolve(arg('--brain') ?? path.dirname(APP));
const WORK = path.resolve(arg('--work') ?? path.dirname(BRAIN));

if (!fs.existsSync(path.join(APP, 'node_modules', 'yaml'))) {
  console.log(`패키지가 아직 없어 경로 채우기와 형식 검사를 못 함 — npm ci --prefix "${APP}" 뒤에 다시 돌린다`);
  process.exit(1);
}
const { fillPlaceholders } = await import('../lib/setup.mjs');
const n = fillPlaceholders({ brain: BRAIN, work: WORK, home: os.homedir() });
console.log(`프로젝트 폴더: ${BRAIN}\n작업 루트: ${WORK}\n경로를 채운 파일: ${n}개`);

const r = spawnSync(process.execPath, [path.join(APP, 'scripts', 'check-vault.mjs'), path.join(BRAIN, 'vault')], { cwd: APP, encoding: 'utf8' });
process.stdout.write(r.stdout.split('\n').slice(-4).join('\n'));
process.exit(r.status ?? 1);
