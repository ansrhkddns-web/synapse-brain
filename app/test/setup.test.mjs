// 처음 세팅 (lib/setup.mjs · lib/setupai.mjs · /api/setup/*) — 임시 폴더에 순정판 모양 보관함을 글로 직접 만들어 쓴다.
// 휴지통은 주입한 가짜(임시 폴더로 옮기기), 설정 파일·Claude 호출도 가짜. 진짜 보관함·설정은 건드리지 않는다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { createStore } from '../lib/store.mjs';
import { loadVault, checkVault, splitFrontmatter } from '../lib/vault.mjs';
import {
  createSetup, composeRole, parseRole, rewriteRouting, rewriteRoster, swapRoot, dirProblem, PROTECTED,
} from '../lib/setup.mjs';
import { createSetupAi, refineSuggestion } from '../lib/setupai.mjs';
import { createServer } from '../server.mjs';

const RESEARCH_BODY = `# 리서치부

조사·비교·트렌드 정리를 맡고, 결과를 \`보고서/R-…\`로 남긴다.

## 하는 일

1. **요청 조사**: 작업 지시대로 조사하고 보고서를 쓴다.
2. **아침 AI 트렌드**: 지난 하루의 소식을 골라 보고서 하나로 정리한다.

## 보고서 쓰는 법

- 맨 위에 **결론 3줄**, 그다음 본문.

## 지킬 것

- 도구를 설치하거나 계정을 만들지 않는다.
`;

const ROUTE_TABLE = `| 내용 | 부서 |
|---|---|
| 일정·정리·요약·여러 부서 조율 | 비서실 |
| 사람이 고친 개발부 설명 | 개발부 |
| 조사·비교·트렌드·도구 검토·보고서 | 리서치부 |
| 되풀이되는 일을 스킬로 | 스킬관리부 |
| 리소스 관리 | 자원관리부 |
| 어디에도 딱 맞지 않는 잡일 | 비정규직 |`;

// 순정판 모양의 작은 설치 폴더: <brain>/vault, <brain>/부서작업, 가짜 홈
function makeBrain({ placeholders = false } = {}) {
  const brain = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-setup-'));
  const root = path.join(brain, 'vault');
  const B = placeholders ? '{{BRAIN}}' : brain;
  const W = placeholders ? '{{WORK}}' : path.dirname(brain);
  const put = (rel, text) => { const p = path.join(brain, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text); };
  const dept = (name, order, workdir, body, extra = '') => put(`vault/부서/${name}/규칙.md`,
    `---\ntype: 부서\nname: ${name}\norder: ${order}\nsummary: ${name} 설명\nworkdir: '${workdir}'\ncolor: "#7c6cf0"\n${extra}---\n${body}`);
  put('vault/CLAUDE.md', `# 공통 규칙\n\n새 결과물은 \`${B}\\부서작업\\<부서>\\\`에 둔다. 작업 루트 \`${W}\\\` 바로 아래에 만들지 않는다.\n\n## 지킬 것 (사용자 전역 규칙 요약)\n\n- 모든 글은 한국어로 쓴다. 코드·파일명·고유명사만 원래 언어로.\n- 파일을 영구 삭제하지 않는다.\n`);
  put('vault/비서실장.md', '---\ntype: 총괄\nname: 관제실\n---\n# 관제실\n\n가운데.\n\n## 거느리는 부서\n\n- [[부서:비서실|01 비서실]] — 옛 설명\n\n부서를 더하거나 빼면 이 목록도 고친다.\n\n## 공통 기록\n\n- [[CLAUDE|공통 규칙]]\n');
  dept('비서실', 1, `${B}\\vault`, `# 비서실\n\n지시를 나눈다.\n\n## 부서 고르는 기준\n\n${ROUTE_TABLE}\n\n표 아래 글.\n\n## 지킬 것\n\n- 작업 파일만 쓴다.\n`);
  dept('개발부', 2, W, '# 개발부\n\n코드를 만든다.\n', 'model: claude-opus-5-5\n');
  dept('리서치부', 4, `${B}\\vault`, RESEARCH_BODY);
  dept('스킬관리부', 5, `${B}\\vault`, '# 스킬관리부\n\n스킬을 만든다.\n');
  dept('자원관리부', 97, W, '# 자원관리부\n\n리소스.\n');
  put('vault/부서/자원관리부/하위/PC사용량.md', '---\ntype: 하위\nname: PC사용량\ndept: 자원관리부\norder: 1\n---\n# PC사용량\n');
  dept('비정규직', 99, W, '# 비정규직\n\n잡일.\n');
  // 순정판에도 있는 틀 — 기록으로 세면 안 된다 (처음 실행이 existing으로 잘못 판정됐던 일)
  put('vault/템플릿/작업.md', '---\ntype: 작업\nid: W-YYMMDD-NNN\ndept: 비서실\nstatus: 대기\n---\n# 틀\n');
  put('부서작업/README.md', `# 부서작업\n\n작업 루트(\`${W}\`) 바로 아래에 만들지 않는다. 이 폴더는 \`${B}\\부서작업\`.\n`);
  const home = path.join(brain, '가짜홈');
  fs.mkdirSync(home, { recursive: true });
  return { brain, root, home, setupDir: path.join(brain, 'setup-state') };
}

// 휴지통 대신 임시 폴더로 옮긴다
function fakeTrash(brain) {
  const moved = [];
  const fn = async (p) => {
    const dest = path.join(brain, '.가짜휴지통', `${moved.length}-${path.basename(p)}`);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.renameSync(p, dest);
    moved.push(p);
  };
  fn.moved = moved;
  return fn;
}

function boot(opts = {}) {
  const b = makeBrain(opts);
  const store = createStore(b.root);
  const trash = fakeTrash(b.brain);
  const setup = createSetup({ root: b.root, brainDir: b.brain, setupDir: b.setupDir, store, home: b.home, trash, exampleDir: opts.exampleDir ?? path.join(b.brain, '예시') });
  return { ...b, store, trash, setup };
}

// 화면의 buildList처럼: 기존 부서는 keep, 꾸러미 부서는 초안으로
function inputFor(setup, names, extra = {}) {
  const existing = setup.listDepts().map((d) => ({ ...d, from: d.name, keep: true }));
  const pre = setup.presets().depts;
  const fresh = names.filter((n) => !existing.some((d) => d.name === n)).map((n) => ({
    name: n, preset: n, summary: pre[n].summary, route: pre[n].route, color: pre[n].color, model: null,
    workdir: pre[n].workdirPath, match: [], role: pre[n].role, units: pre[n].units ?? [],
  }));
  const fixed = (d) => ['경영지원실', '자원관리부', '비정규직'].includes(d.name);
  const list = [...existing.filter((d) => !fixed(d)), ...fresh.filter((d) => !fixed(d)), ...[...existing, ...fresh].filter(fixed)];
  return { depts: list, remove: [], createDirs: true, ...extra };
}

const snapshot = (dir) => {
  const out = {};
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) { out[p] = 'dir'; walk(p); } else out[p] = fs.readFileSync(p, 'utf8'); } };
  walk(dir);
  return out;
};

test('T1 처음 실행 판정: fresh → existing(파일 안 만듦), resume → later → done', async () => {
  const { setup, store, setupDir } = boot();
  assert.equal(setup.status().mode, 'fresh');
  assert.equal(setup.status().firstRun, true);
  await store.createTask({ dept: '비서실', instruction: '시험' });
  const s = setup.status();
  assert.equal(s.mode, 'existing');
  assert.equal(s.firstRun, false);
  assert.equal(s.records, 1);
  assert.equal(fs.existsSync(path.join(setupDir, 'setup.json')), false);
  // 쓰던 보관함에서 세팅을 열어 단계를 옮겨도 처음 실행으로 바뀌지 않는다 (첫 화면이 세팅으로 넘어가던 일)
  setup.patchState({ step: 'ai' });
  assert.equal(setup.status().mode, 'existing');
  assert.equal(setup.status().firstRun, false);
  setup.complete();
  assert.equal(setup.status().mode, 'done');

  const b = boot();
  b.setup.patchState({ step: 'ai' });
  assert.equal(b.setup.status().mode, 'resume');
  assert.equal(b.setup.status().firstRun, true);
  b.setup.dismiss();
  assert.equal(b.setup.status().mode, 'later');
  assert.equal(b.setup.status().firstRun, false);
  b.setup.complete();
  assert.equal(b.setup.status().mode, 'done');
  assert.equal(b.setup.readState().done.finish, true);
});

test('T2 상태 저장: 준 칸만 덮고 draft를 합치며, 64KB를 넘으면 400, 임시 파일이 남지 않음', () => {
  const { setup, setupDir } = boot();
  setup.patchState({ step: 'chief', done: { start: true }, draft: { chief: { callName: '사장님' } } });
  const s = setup.patchState({ done: { ai: true }, skipped: ['ai', '없는단계'], draft: { depts: { packs: ['creator'] } } });
  assert.equal(s.step, 'chief');
  assert.deepEqual([s.done.start, s.done.ai, s.done.depts], [true, true, false]);
  assert.deepEqual(s.skipped, ['ai']);
  assert.deepEqual(s.draft, { chief: { callName: '사장님' }, depts: { packs: ['creator'] } });
  assert.ok(s.startedAt);
  assert.throws(() => setup.patchState({ draft: { big: 'x'.repeat(70_000) } }), (e) => e.status === 400);
  assert.throws(() => setup.patchState({ step: '없음' }), (e) => e.status === 400);
  assert.equal(fs.readdirSync(setupDir).some((n) => n.endsWith('.tmp')), false);
  assert.deepEqual(setup.readState().draft.depts, { packs: ['creator'] });
});

test('T3 역할 문서: 조립과 풀기가 맞물리고, 순정판 리서치부는 칸으로 못 나눔, 빈 칸은 머리말째 빠짐', () => {
  const role = { intro: '조사를 맡는다.', duties: ['조사한다', '비교한다'], steps: ['읽는다', '쓴다'], rules: ['출처를 단다'], report: '보고서 링크.', extra: '' };
  const text = composeRole('리서치부', role);
  assert.match(text, /^# 리서치부\n\n조사를 맡는다\.\n\n## 맡는 일\n\n- 조사한다\n- 비교한다\n\n## 일하는 순서\n\n1\. 읽는다\n2\. 쓴다/);
  const back = parseRole(text);
  assert.equal(back.structured, true);
  assert.deepEqual(back.role, role);
  // 줄바꿈과 앞의 기호는 정리된다
  assert.match(composeRole('X', { duties: ['- 한 줄\n둘째'] }), /- 한 줄 둘째/);
  const research = parseRole(RESEARCH_BODY);
  assert.equal(research.structured, false);
  assert.match(research.role.extra, /## 보고서 쓰는 법/);
  assert.equal(research.role.duties.length, 2);
  const sparse = composeRole('빈부서', { intro: '소개만', duties: [], rules: [] });
  assert.equal(sparse, '# 빈부서\n\n소개만\n');
});

test('T4 표 다시 쓰기: 더하고 빼도 사람이 고친 칸과 표 밖 글은 그대로, 표가 없으면 새로 넣고 경고', () => {
  const text = `# 비서실\n\n## 부서 고르는 기준\n\n${ROUTE_TABLE}\n\n표 아래 글.\n\n## 지킬 것\n\n- x\n`;
  const depts = [
    { name: '비서실', order: 1 }, { name: '개발부', order: 2 },
    { name: '대본부', order: 3, route: '대본|자막' }, { name: '영상편집부', order: 4, summary: '편집 설명' },
    { name: '스킬관리부', order: 5 }, { name: '자원관리부', order: 97 }, { name: '비정규직', order: 99 },
  ];
  const r = rewriteRouting(text, depts);
  assert.equal(r.warning, null);
  assert.match(r.text, /\| 사람이 고친 개발부 설명 \| 개발부 \|/);
  assert.match(r.text, /\| 대본·자막 \| 대본부 \|/);
  assert.match(r.text, /\| 편집 설명 \| 영상편집부 \|/);
  assert.doesNotMatch(r.text, /리서치부/);
  assert.equal(r.text.split('\n').filter((l) => l.startsWith('| ')).length, 8);
  assert.ok(r.text.startsWith('# 비서실\n\n## 부서 고르는 기준\n\n| 내용 | 부서 |'));
  assert.ok(r.text.endsWith('| 어디에도 딱 맞지 않는 잡일 | 비정규직 |\n\n표 아래 글.\n\n## 지킬 것\n\n- x\n'));
  const none = rewriteRouting('# 비서실\n\n소개.\n\n## 지킬 것\n\n- x\n', depts);
  assert.ok(none.warning);
  assert.match(none.text, /## 부서 고르는 기준\n\n\| 내용 \| 부서 \|[\s\S]*\n\n## 지킬 것/);
});

test('T5 목록 다시 쓰기: order 순 줄, 뒤 글 그대로', () => {
  const text = '# 관제실\n\n## 거느리는 부서\n\n- [[부서:비서실|01 비서실]] — 옛\n- [[부서:개발부|02 개발부]] — 옛\n\n부서를 더하거나 빼면 이 목록도 고친다.\n\n## 공통 기록\n';
  const out = rewriteRoster(text, [{ name: '비정규직', order: 99, summary: '잡일' }, { name: '비서실', order: 1, summary: '나눈다' }, { name: '대본부', order: 3, summary: '대본' }]);
  assert.equal(out, '# 관제실\n\n## 거느리는 부서\n\n- [[부서:비서실|01 비서실]] — 나눈다\n- [[부서:대본부|03 대본부]] — 대본\n- [[부서:비정규직|99 비정규직]] — 잡일\n\n부서를 더하거나 빼면 이 목록도 고친다.\n\n## 공통 기록\n');
  const added = rewriteRoster('# 관제실\n\n## 공통 기록\n', [{ name: '비서실', order: 1, summary: 'x' }]);
  assert.match(added, /## 거느리는 부서\n\n- \[\[부서:비서실\|01 비서실\]\] — x\n\n## 공통 기록/);
});

test('T6 관제실 칸: 처음엔 넣고 두 번째엔 갈아 끼움, 다른 말이면 지킬 것 첫 줄을 바꾸고 줄이 없으면 경고만', async () => {
  const { setup, root, brain } = boot();
  const workRoot = path.dirname(brain);
  const p1 = setup.planChief({ callName: '대표님', about: '영상 채널 운영\n협찬 정산도 함', language: '한국어', tone: '존댓말·짧게' }, workRoot);
  const claude = p1.files.find((f) => f.rel === 'CLAUDE.md');
  assert.match(claude.after, /## 사용자와 말투\n\n- 사용자를 「대표님」이라고 부른다\.\n- 사용자가 하는 일: 영상 채널 운영\n  협찬 정산도 함\n- 글은 한국어로, 존댓말로 짧고 분명하게 쓴다\.\n- 작업 루트 폴더는 `.+`이다\./);
  assert.ok(claude.after.indexOf('## 사용자와 말투') < claude.after.indexOf('## 지킬 것'));
  assert.ok(claude.lines.some((l) => l.op === '+'));
  // 계획은 쓰지 않는다
  assert.doesNotMatch(fs.readFileSync(path.join(root, 'CLAUDE.md'), 'utf8'), /사용자와 말투/);
  // 계획 뒤 문서가 바뀌면 지문이 달라 막힌다
  const cf = path.join(root, 'CLAUDE.md');
  const keep = fs.readFileSync(cf, 'utf8');
  fs.writeFileSync(cf, `${keep}
바깥에서 고침
`);
  const r = await setup.applyChief({ callName: '대표님', about: '영상 채널 운영', language: '한국어', tone: '존댓말·짧게' }, workRoot, p1.hash).catch((e) => e);
  assert.equal(r.status, 409);
  fs.writeFileSync(cf, keep);
  const p1b = setup.planChief({ callName: '대표님', about: '영상 채널 운영', language: '한국어', tone: '존댓말·짧게' }, workRoot);
  await setup.applyChief({ callName: '대표님', about: '영상 채널 운영', language: '한국어', tone: '존댓말·짧게' }, workRoot, p1b.hash);
  const p2 = setup.planChief({ callName: '사장님', about: '', language: 'English', tone: '반말·짧게' }, workRoot);
  await setup.applyChief({ callName: '사장님', about: '', language: 'English', tone: '반말·짧게' }, workRoot, p2.hash);
  const c = fs.readFileSync(path.join(root, 'CLAUDE.md'), 'utf8');
  assert.equal(c.split('## 사용자와 말투').length, 2);
  assert.match(c, /「사장님」/);
  assert.doesNotMatch(c, /대표님|하는 일:/);
  assert.match(c, /- 모든 글은 English로 쓴다\. 코드·파일명·고유명사만 원래 언어로\./);
  const chief = fs.readFileSync(path.join(root, '비서실장.md'), 'utf8');
  assert.equal(chief.split('\n## 사용자\n').length, 2);
  assert.ok(chief.indexOf('## 사용자') < chief.indexOf('## 거느리는 부서'));
  assert.match(chief, /- 말: English · 반말·짧게/);
  const st = setup.readState();
  assert.equal(st.workRoot, workRoot);
  assert.equal(st.done.chief, true);
  assert.equal(st.draft.chief.callName, '사장님');
  // 그 줄이 없으면 바꾸지 않고 경고만
  fs.writeFileSync(path.join(root, 'CLAUDE.md'), '# 공통\n\n## 지킬 것\n\n- 다른 줄\n');
  const p3 = setup.planChief({ callName: '', about: '', language: '日本語', tone: '존댓말·자세히' }, workRoot);
  assert.equal(p3.warnings.length, 1);
  assert.match(p3.files[0].after, /- 다른 줄/);
  assert.doesNotMatch(p3.files[0].after, /부른다/);
  assert.equal(checkVault(loadVault(root)).errors.length, 0);
});

test('T7 작업 루트 바꾸기: 루트가 설치 폴더의 앞부분이어도 설치 폴더 경로가 깨지지 않음', async () => {
  const brainP = 'D:\\Work\\SYNAPSE BRAIN';
  const t = `설치 \`${brainP}\\vault\` · 루트 \`D:\\Work\\\` · 결과물 \`${brainP}\\부서작업\``;
  const u = swapRoot(t, brainP, 'D:\\Work', 'E:\\Projects');
  assert.equal(u, `설치 \`${brainP}\\vault\` · 루트 \`E:\\Projects\\\` · 결과물 \`${brainP}\\부서작업\``);
  assert.equal(swapRoot(t, brainP, 'D:\\Work', 'D:\\Work'), t);
  assert.equal(swapRoot(t, brainP, 'F:\\없음', 'E:\\x'), t);
  // 실제 문서: 관제실 저장이 루트를 바꾼다
  const { setup, root, brain } = boot();
  const newRoot = path.join(brain, '새루트');
  fs.mkdirSync(newRoot);
  const p = setup.planChief({ callName: '', about: '', language: '한국어', tone: '존댓말·짧게' }, newRoot);
  await setup.applyChief({ callName: '', about: '', language: '한국어', tone: '존댓말·짧게' }, newRoot, p.hash);
  const c = fs.readFileSync(path.join(root, 'CLAUDE.md'), 'utf8');
  assert.ok(c.includes(`\`${brain}\\부서작업\\<부서>\\\``), '설치 폴더 경로가 그대로');
  assert.ok(c.includes(`작업 루트 \`${newRoot}\\\``));
  const readme = fs.readFileSync(path.join(brain, '부서작업', 'README.md'), 'utf8');
  assert.ok(readme.includes(`(\`${newRoot}\`)`) && readme.includes(`\`${brain}\\부서작업\``));
  // 옛 루트를 작업 폴더로 쓰던 부서(개발부·자원관리부·비정규직)는 새 루트로 따라가고, 다른 부서는 그대로
  assert.ok(p.files.some((f) => f.rel === '부서/개발부/규칙.md'), '미리보기에도 보인다');
  const wd = (n) => parseYaml(splitFrontmatter(fs.readFileSync(path.join(root, '부서', n, '규칙.md'), 'utf8')).yaml).workdir;
  for (const n of ['개발부', '자원관리부', '비정규직']) assert.equal(wd(n), newRoot, n);
  assert.equal(wd('리서치부'), `${brain}\\vault`);
  assert.equal(checkVault(loadVault(root)).errors.length, 0);
});

test('T7-2 자리표시가 남은 설치판: 관제실 저장이 채운다', async () => {
  const { setup, root, brain } = boot({ placeholders: true });
  assert.equal(setup.status().placeholders, true);
  assert.equal(setup.preflight().find((x) => x.key === 'paths').ok, false);
  const work = path.join(brain, '루트');
  fs.mkdirSync(work);
  const p = setup.planChief({ callName: '', about: '', language: '한국어', tone: '존댓말·짧게' }, work);
  await setup.applyChief({ callName: '', about: '', language: '한국어', tone: '존댓말·짧게' }, work, p.hash);
  assert.equal(setup.status().placeholders, false);
  const dev = fs.readFileSync(path.join(root, '부서', '개발부', '규칙.md'), 'utf8');
  assert.ok(dev.includes(`workdir: '${work}'`));
  assert.ok(fs.readFileSync(path.join(root, 'CLAUDE.md'), 'utf8').includes(`${brain}\\부서작업`));
  assert.ok(fs.existsSync(path.join(root, '작업')));
});

test('T8 계획 검사: 못 쓰는 이름·중복·색·모델·UNC·시스템 폴더, 잠긴 부서·기록 있는 부서 지우기', async () => {
  const { setup, store } = boot();
  const base = { summary: 's', route: 'r', color: '#123456', model: null, match: [], units: [] };
  const ok = path.join(os.tmpdir());
  const plan = setup.planDepts({
    depts: [
      { ...base, name: '나/쁜', workdir: ok },
      { ...base, name: '같은부', workdir: ok }, { ...base, name: '같은부', workdir: ok },
      { ...base, name: '색부', color: 'red', workdir: ok },
      { ...base, name: '모델부', model: 'gpt-5', workdir: ok },
      { ...base, name: '공유부', workdir: '\\\\서버\\공유' },
      { ...base, name: '윈도부', workdir: 'C:\\Windows\\System32' },
    ],
    remove: ['비서실', '비정규직', '스킬관리부'],
  });
  const has = (re) => assert.ok(plan.errors.some((e) => re.test(e)), `${re} 없음: ${plan.errors.join(' / ')}`);
  has(/나\/쁜: 이름에 쓸 수 없는/);
  has(/같은부: 같은 이름/);
  has(/색부: 색은/);
  has(/모델부: 모델 이름/);
  has(/공유부: 작업 폴더 — 네트워크/);
  has(/윈도부: 작업 폴더 — 부서가 일할 폴더로 쓸 수 없는/);
  has(new RegExp(`비서실: ${PROTECTED.비서실.why}`));
  has(/비정규직: .*지우거나/);
  assert.deepEqual(plan.confirms, [{ dept: '스킬관리부', why: PROTECTED.스킬관리부.why }]);
  assert.equal(plan.ok, false);
  // 기록 있는 부서
  await store.createTask({ dept: '개발부', instruction: '일' });
  const p2 = setup.planDepts({ depts: inputFor(setup, []).depts.filter((d) => d.name !== '개발부'), remove: ['개발부'] });
  assert.ok(p2.errors.some((e) => /개발부: 이 부서 앞으로 기록 1건/.test(e)), p2.errors.join(' / '));
  // 이름 바꾸기는 아직 안 된다
  const p3 = setup.planDepts({ depts: [{ ...base, name: '새이름', from: '개발부', workdir: ok }] });
  assert.ok(p3.errors.some((e) => /이름 바꾸기는 아직/.test(e)));
});

test('T9 계획은 디스크에 아무것도 쓰지 않는다', () => {
  const { setup, brain } = boot();
  const before = snapshot(brain);
  const input = inputFor(setup, ['대본부', '영상편집부', '채널운영부'], { remove: ['개발부'] });
  input.depts = input.depts.filter((d) => d.name !== '개발부');
  const plan = setup.planDepts(input);
  assert.equal(plan.ok, true, plan.errors.join(' / '));
  assert.ok(plan.create.length > 0 && plan.update.length > 0 && plan.mkdirs.length > 0 && plan.trash.length === 1);
  assert.deepEqual(snapshot(brain), before);
});

test('T10 저장: 꾸러미 부서 셋 → 형식 오류 0, 규칙·하위·표·목록·작업 폴더, keep 부서 본문은 바이트까지 같음', async () => {
  const { setup, root, brain, store } = boot();
  const devBefore = fs.readFileSync(path.join(root, '부서', '개발부', '규칙.md'), 'utf8');
  const resBefore = splitFrontmatter(fs.readFileSync(path.join(root, '부서', '리서치부', '규칙.md'), 'utf8')).body;
  const input = inputFor(setup, ['대본부', '영상편집부', '채널운영부']);
  const plan = setup.planDepts(input);
  assert.equal(plan.ok, true, plan.errors.join(' / '));
  const r = await setup.applyDepts(input, { hash: plan.hash, confirmed: [] });
  assert.equal(r.ok, true);
  assert.equal(r.check.errors, 0);
  assert.equal(checkVault(loadVault(root)).errors.length, 0);
  for (const d of ['대본부', '영상편집부', '채널운영부']) {
    const t = fs.readFileSync(path.join(root, '부서', d, '규칙.md'), 'utf8');
    const y = parseYaml(splitFrontmatter(t).yaml);
    assert.equal(y.type, '부서');
    assert.equal(y.model, undefined, 'model 칸 없음 = 기본 모델');
    assert.ok(fs.existsSync(y.workdir), `${d} 작업 폴더`);
    assert.ok(y.workdir.startsWith(path.join(brain, '부서작업')));
    assert.match(splitFrontmatter(t).body, /## 맡는 일/);
  }
  assert.ok(fs.existsSync(path.join(root, '부서', '영상편집부', '하위', '쇼츠.md')));
  const route = fs.readFileSync(path.join(root, '부서', '비서실', '규칙.md'), 'utf8');
  assert.match(route, /\| 영상 주제·구성안·대본·자막 원고 \| 대본부 \|/);
  assert.match(route, /\| 사람이 고친 개발부 설명 \| 개발부 \|/);
  assert.match(route, /표 아래 글\./);
  const chief = fs.readFileSync(path.join(root, '비서실장.md'), 'utf8');
  assert.match(chief, /- \[\[부서:대본부\|0\d 대본부\]\] — 영상 주제 선정/);
  assert.match(chief, /- \[\[부서:비정규직\|99 비정규직\]\]/);
  // keep 부서: 개발부는 그대로, 리서치부는 순서 칸만 바뀌고 본문은 같다
  assert.equal(fs.readFileSync(path.join(root, '부서', '개발부', '규칙.md'), 'utf8'), devBefore);
  const resAfter = fs.readFileSync(path.join(root, '부서', '리서치부', '규칙.md'), 'utf8');
  assert.equal(splitFrontmatter(resAfter).body, resBefore);
  assert.match(resAfter, /^order: 3$/m);
  assert.ok(store.depts().some((d) => d.name === '대본부'), '저장 뒤 캐시를 버린다');
  assert.equal(setup.readState().done.depts, true);
  assert.equal(setup.readState().lastApply, r.id);
});

test('T11 지문: 계획 뒤 파일이 바뀌면 409, 디스크는 그대로', async () => {
  const { setup, root, brain } = boot();
  const input = inputFor(setup, ['대본부']);
  const plan = setup.planDepts(input);
  const f = path.join(root, '부서', '비서실', '규칙.md');
  fs.writeFileSync(f, `${fs.readFileSync(f, 'utf8')}\n옵시디언에서 고침\n`);
  const before = snapshot(brain);
  const e = await setup.applyDepts(input, { hash: plan.hash }).catch((x) => x);
  assert.equal(e.status, 409);
  assert.deepEqual(snapshot(brain), before);
});

test('T12 되돌리기: 고친 문서는 전으로, 새 부서 폴더는 휴지통으로. 휴지통으로 보낸 부서가 있으면 ok: false', async () => {
  const { setup, root, trash } = boot();
  const route0 = fs.readFileSync(path.join(root, '부서', '비서실', '규칙.md'), 'utf8');
  const chief0 = fs.readFileSync(path.join(root, '비서실장.md'), 'utf8');
  const input = inputFor(setup, ['대본부', '영상편집부']);
  const plan = setup.planDepts(input);
  await setup.applyDepts(input, { hash: plan.hash });
  assert.ok(fs.existsSync(path.join(root, '부서', '대본부')));
  const u = await setup.undoLast();
  assert.equal(u.ok, true);
  assert.equal(fs.readFileSync(path.join(root, '부서', '비서실', '규칙.md'), 'utf8'), route0);
  assert.equal(fs.readFileSync(path.join(root, '비서실장.md'), 'utf8'), chief0);
  assert.equal(fs.existsSync(path.join(root, '부서', '대본부')), false);
  assert.equal(fs.existsSync(path.join(root, '부서', '영상편집부')), false);
  assert.ok(trash.moved.length >= 2);
  assert.equal(checkVault(loadVault(root)).errors.length, 0);
  assert.equal((await setup.undoLast()).ok, false, '두 번 되돌리지 않는다');
  // 부서를 휴지통으로 보낸 저장은 되돌리지 못한다
  const in2 = inputFor(setup, [], { remove: ['개발부'] });
  in2.depts = in2.depts.filter((d) => d.name !== '개발부');
  const p2 = setup.planDepts(in2);
  assert.equal(p2.ok, true, p2.errors.join(' / '));
  const r2 = await setup.applyDepts(in2, { hash: p2.hash });
  assert.equal(r2.trashed, 1);
  assert.equal(fs.existsSync(path.join(root, '부서', '개발부')), false);
  const u2 = await setup.undoLast();
  assert.equal(u2.ok, false);
  assert.match(u2.reason, /휴지통으로 보낸 부서/);
  // 경고 부서는 확인 없이 지우지 못한다
  const in3 = inputFor(setup, [], { remove: ['스킬관리부'] });
  in3.depts = in3.depts.filter((d) => d.name !== '스킬관리부');
  const p3 = setup.planDepts(in3);
  assert.equal((await setup.applyDepts(in3, { hash: p3.hash }).catch((e) => e)).status, 400);
});

test('T13 경로: safeDir 통과·거부 표, dirs는 폴더 이름만(점 폴더 빼고), makeDir는 한 단계만', () => {
  const home = 'C:\\Users\\someone';
  const cases = [
    ['D:\\Work\\영상', {}, null],
    ['D:\\', {}, null],
    ['D:\\', { pick: true }, /드라이브 뿌리/],
    ['상대\\경로', {}, /절대 경로/],
    ['D:\\a\\..\\b', {}, /절대 경로|\.\./],
    ['\\\\서버\\공유\\폴더', {}, /네트워크/],
    ['\\\\?\\C:\\x', {}, /네트워크/],
    ['D:\\a<b', {}, /쓸 수 없는/],
    ['D:\\끝점.', {}, /끝이 점/],
    ['C:\\Program Files\\x', { pick: true }, /쓸 수 없는 곳/],
    ['C:\\Program Files\\x', {}, null],
    [`${home}\\AppData\\Local\\x`, { pick: true }, /쓸 수 없는 곳/],
    [`${home}\\.codex`, { pick: true }, /쓸 수 없는 곳/],
    [`${home}\\문서`, { pick: true }, null],
    ['D:\\x\ny', {}, /쓸 수 없는 글자/],
    ['D:', {}, /3~240/],
  ];
  for (const [p, o, want] of cases) {
    const got = dirProblem(p, { home, platform: 'win32', ...o });
    if (want == null) assert.equal(got, null, `${p}: ${got}`);
    else assert.match(String(got), want, `${p}: ${got}`);
  }
  const { setup, brain } = boot();
  const top = path.join(brain, '고르기');
  for (const d of ['나다', '가', '.숨김', '$휴지', '10번', '2번']) fs.mkdirSync(path.join(top, d), { recursive: true });
  fs.writeFileSync(path.join(top, '파일.txt'), '내용');
  const r = setup.dirs(top);
  assert.deepEqual(r.dirs.map((d) => d.name), ['2번', '10번', '가', '나다']);
  assert.equal(r.parent, brain);
  assert.ok(r.dirs.every((d) => Object.keys(d).join() === 'name,path'));
  assert.ok(setup.dirs('').drives.length > 0);
  assert.throws(() => setup.dirs(path.join(top, '없음')), (e) => e.status === 400);
  const m = setup.makeDir(top, '새 폴더');
  assert.ok(fs.statSync(m.path).isDirectory());
  assert.throws(() => setup.makeDir(top, '새 폴더'), (e) => e.status === 409);
  assert.throws(() => setup.makeDir(top, '아래\\더'), (e) => e.status === 400);
  assert.throws(() => setup.makeDir(path.join(top, '없는곳'), '가'), (e) => e.status === 400);
});

test('T14 꾸러미 자료: packs.yaml이 읽히고 규칙에 맞으며, 35개를 한꺼번에 넣어도 계획 오류 0', () => {
  const { setup } = boot();
  const p = setup.presets();
  assert.equal(p.error, undefined);
  const names = Object.keys(p.depts);
  assert.equal(names.length, 35);
  assert.equal(p.packs.length, 12);
  assert.equal(p.packs[0].id, 'basic');
  for (const pack of p.packs) {
    for (const d of pack.depts) assert.ok(p.depts[d], `${pack.id}의 ${d}가 depts에 없음`);
    const colors = pack.depts.map((d) => p.depts[d].color);
    assert.equal(new Set(colors).size, colors.length, `${pack.id} 안에 같은 색`);
    assert.ok(pack.name && pack.for && Array.isArray(pack.firstTasks));
  }
  for (const [n, d] of Object.entries(p.depts)) {
    assert.ok(n.length <= 20 && !/[\\/:*?"<>|#[\]]/.test(n), n);
    assert.match(d.color, /^#[0-9a-f]{6}$/i, n);
    assert.ok(['@부서작업', '@작업루트', '@보관함', '@고르기'].includes(d.workdir), `${n}: ${d.workdir}`);
    assert.equal(d.model, undefined, n);
    for (const k of ['duties', 'steps', 'rules']) for (const l of d.role[k]) assert.ok(l.length <= 160, `${n}.${k}`);
  }
  const raw = fs.readFileSync(path.join(import.meta.dirname, '..', 'presets', 'packs.yaml'), 'utf8');
  assert.doesNotMatch(raw, /[A-Za-z]:\\/);
  const plan = setup.planDepts(inputFor(setup, names, { company: '시험회사' }));
  assert.deepEqual(plan.errors, []);
  assert.equal(plan.ok, true);
});

test('T15 경영지원실: 예시 폴더를 옮기며 <회사 이름>을 바꾸고, 예시가 없으면 초안으로', async () => {
  const b = makeBrain();
  const ex = path.join(b.brain, '예시');
  const put = (rel, text) => { const p = path.join(ex, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text); };
  put('부서/경영지원실/규칙.md', `---\ntype: 부서\nname: 경영지원실\norder: 90\nsummary: 예시 설명\nworkdir: '{{BRAIN}}\\부서작업\\경영지원실'\ncolor: "#c9a227"\nmodel: claude-opus-5-5\n---\n# 경영지원실\n\n폴더: \`{{BRAIN}}\\부서작업\\경영지원실\\<회사 이름>\\\`\n\n[[하위:경영지원실/재경부|재경부]]\n`);
  put('부서/경영지원실/하위/재경부.md', '---\ntype: 하위\nname: 재경부\ndept: 경영지원실\norder: 1\n---\n# 재경부\n\n`<회사 이름>\\재경부`\n');
  put('부서작업/경영지원실/회사 이름/재경부/세무달력.yaml', 'items: []\n');
  const store = createStore(b.root);
  const setup = createSetup({ root: b.root, brainDir: b.brain, setupDir: b.setupDir, store, home: b.home, trash: fakeTrash(b.brain) });
  const noCompany = setup.planDepts(inputFor(setup, ['경영지원실']));
  assert.ok(noCompany.errors.some((e) => /회사 폴더 이름/.test(e)));
  const input = inputFor(setup, ['경영지원실'], { company: '내회사' });
  const plan = setup.planDepts(input);
  assert.equal(plan.ok, true, plan.errors.join(' / '));
  assert.deepEqual(plan.copies.map((c) => c.to), ['부서작업/경영지원실/내회사/재경부/세무달력.yaml']);
  await setup.applyDepts(input, { hash: plan.hash });
  const rule = fs.readFileSync(path.join(b.root, '부서', '경영지원실', '규칙.md'), 'utf8');
  assert.match(rule, /경영지원실\\내회사\\/);
  assert.doesNotMatch(rule, /<회사 이름>|\{\{BRAIN\}\}/);
  const y = parseYaml(splitFrontmatter(rule).yaml);
  assert.equal(y.order, 90);
  assert.equal(y.model, undefined);
  assert.match(fs.readFileSync(path.join(b.root, '부서', '경영지원실', '하위', '재경부.md'), 'utf8'), /내회사\\재경부/);
  assert.ok(fs.existsSync(path.join(b.brain, '부서작업', '경영지원실', '내회사', '재경부', '세무달력.yaml')));
  assert.equal(checkVault(loadVault(b.root)).errors.length, 0);
  assert.match(fs.readFileSync(path.join(b.root, '부서', '비서실', '규칙.md'), 'utf8'), /\| 세금·회계·계약·인사노무·총무 같은 사업체 관리 \| 경영지원실 \|/);

  // 예시가 없으면 꾸러미 초안의 역할과 하위 항목으로
  const c = boot();
  const in2 = inputFor(c.setup, ['경영지원실'], { company: '회사' });
  const p2 = c.setup.planDepts(in2);
  assert.equal(p2.ok, true, p2.errors.join(' / '));
  assert.equal(p2.copies.length, 0);
  await c.setup.applyDepts(in2, { hash: p2.hash });
  assert.match(fs.readFileSync(path.join(c.root, '부서', '경영지원실', '규칙.md'), 'utf8'), /## 지킬 것\n\n- 신고 제출/);
  for (const u of ['재경부', '법무부', '인사노무부', '총무부']) assert.ok(fs.existsSync(path.join(c.root, '부서', '경영지원실', '하위', `${u}.md`)), u);
});

// 서버째 띄우기 (가짜 SDK, 임시 설정 파일, 가짜 휴지통)
function fakeQuery() {
  const calls = [];
  const fn = ({ prompt, options }) => {
    calls.push({ prompt, options });
    return (async function* () {
      yield { type: 'system', subtype: 'init', session_id: `sess-${calls.length}` };
      yield { type: 'result', subtype: 'success', total_cost_usd: 0, result: '' };
    })();
  };
  fn.calls = calls;
  return fn;
}
async function bootServer(b, { queryFn = fakeQuery() } = {}) {
  const settings = path.join(b.brain, '가짜설정', 'settings.json');
  let srv, port;
  for (let i = 0; i < 5; i++) {
    srv = createServer({ root: b.root, brainDir: b.brain, port: 0, runner: { queryFn }, externalDir: path.join(b.root, '.external'), setup: { hooks: { file: settings }, trash: fakeTrash(b.brain), home: b.home } });
    port = await srv.listen();
    if (![6000, 6665, 6666, 6667, 6668, 6669, 6697, 10080].includes(port)) break;
    srv.close();
  }
  const api = async (method, url, body, headers = {}) => {
    const r = await fetch(`http://127.0.0.1:${port}${url}`, { method, headers: { 'content-type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, body: await r.json() };
  };
  return { srv, api, settings, queryFn };
}

test('T16 API 흐름: 상태 → 저장 → 꾸러미 → 계획 → 저장 → 지도에 새 부서, 다른 Origin 403, 확인 없는 훅 400', async () => {
  const b = makeBrain();
  const { srv, api, settings } = await bootServer(b);
  try {
    const s = await api('GET', '/api/setup/status');
    assert.equal(s.status, 200);
    assert.equal(s.body.mode, 'fresh');
    assert.equal(s.body.firstRun, true);
    assert.ok(Array.isArray(s.body.preflight) && s.body.preflight.some((x) => x.key === 'vault' && x.ok));
    assert.equal(fs.existsSync(path.join(b.root, '.data', 'setup.json')), false);
    const st = await api('PUT', '/api/setup/state', { step: 'depts', draft: { depts: { packs: ['creator'] } } });
    assert.equal(st.body.step, 'depts');
    assert.ok(fs.existsSync(path.join(b.root, '.data', 'setup.json')));
    const pre = await api('GET', '/api/setup/presets');
    assert.equal(pre.body.packs.length, 12);
    const depts = await api('GET', '/api/setup/depts');
    assert.equal(depts.body.protected.비서실.level, 'lock');
    const research = depts.body.depts.find((d) => d.name === '리서치부');
    assert.equal(research.structured, false);
    assert.equal(research.route, '조사·비교·트렌드·도구 검토·보고서');
    const p = pre.body.depts.대본부;
    const input = {
      depts: [...depts.body.depts.map((d) => ({ ...d, from: d.name, keep: true })),
        { name: '대본부', preset: '대본부', summary: p.summary, route: p.route, color: p.color, model: null, workdir: p.workdirPath, match: [], role: p.role, units: [] }],
      remove: [], createDirs: true,
    };
    const plan = await api('POST', '/api/setup/depts/plan', input);
    assert.equal(plan.status, 200);
    assert.equal(plan.body.ok, true, plan.body.errors?.join(' / '));
    assert.ok(plan.body.create.some((c) => c.rel === '부서/대본부/규칙.md'));
    const bad = await api('POST', '/api/setup/depts/apply', { ...input, hash: 'xx', confirmed: [] });
    assert.equal(bad.status, 409);
    const evil = await api('POST', '/api/setup/depts/apply', { ...input, hash: plan.body.hash, confirmed: [] }, { origin: 'http://evil.example' });
    assert.equal(evil.status, 403);
    const ok = await api('POST', '/api/setup/depts/apply', { ...input, hash: plan.body.hash, confirmed: [] }, { origin: 'http://localhost:5173' });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal(ok.body.check.errors, 0);
    const state = await api('GET', '/api/state');
    assert.ok(state.body.depts.some((d) => d.name === '대본부'));
    const hooks = await api('POST', '/api/setup/hooks', { action: 'install' });
    assert.equal(hooks.status, 400);
    assert.equal(fs.existsSync(settings), false);
    const hooks2 = await api('POST', '/api/setup/hooks', { action: 'install', confirm: true });
    assert.equal(hooks2.status, 200);
    assert.equal(hooks2.body.installed, true);
    assert.equal((await api('POST', '/api/setup/hooks', { action: 'remove', confirm: true })).body.installed, false);
    const later = await api('POST', '/api/setup/dismiss', {});
    assert.ok(later.body.dismissedAt);
    assert.equal((await api('GET', '/api/setup/status')).body.mode, 'later');
    const dirs = await api('GET', `/api/setup/dirs?path=${encodeURIComponent(b.brain)}`);
    assert.ok(dirs.body.dirs.some((d) => d.name === 'vault'));
  } finally { srv.close(); }
});

test('T17 Claude 상태: 메일 같은 다른 칸은 버리고, 깨진 출력·실행 파일 없음도 다룬다', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-ai-'));
  const exe = path.join(dir, 'claude.exe');
  fs.writeFileSync(exe, '');
  const old = process.env.BRAIN_CLAUDE_EXE;
  try {
    process.env.BRAIN_CLAUDE_EXE = exe;
    let calls = 0;
    const ai = createSetupAi({ appDir: dir, exec: async (f, args) => { calls++; assert.deepEqual(args, ['auth', 'status']); return { code: 0, stdout: '안내 글\n{"loggedIn":true,"authMethod":"claude.ai","apiProvider":"firstParty","email":"x@y.z","orgName":"회사"}\n' }; } });
    const s = await ai.claude();
    assert.deepEqual(s, { found: true, loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty', error: null });
    assert.equal(JSON.stringify(s).includes('x@y.z'), false);
    await ai.claude();
    assert.equal(calls, 1, '5초 동안 기억');
    // 로그아웃 상태: 끝 코드 1이어도 JSON이면 그 값
    const out = createSetupAi({ appDir: dir, exec: async () => ({ code: 1, stdout: '{"loggedIn": false, "authMethod": "none", "apiProvider": "firstParty"}' }) });
    assert.equal((await out.claude()).loggedIn, false);
    assert.equal((await out.claude()).authMethod, 'none');
    const broken = createSetupAi({ appDir: dir, exec: async () => ({ code: 1, stdout: '알 수 없는 출력' }) });
    assert.deepEqual(await broken.claude(), { found: true, loggedIn: false, authMethod: null, apiProvider: null, error: '상태를 읽지 못함' });
    process.env.BRAIN_CLAUDE_EXE = path.join(dir, '없는파일.exe');
    const none = createSetupAi({ appDir: dir, exec: async () => { throw new Error('부르면 안 됨'); } });
    assert.equal((await none.claude()).found, false);
    assert.throws(() => none.login(), (e) => e.status === 409);
    // 로그인 창: 띄우기만 하고, 떠 있는 동안 또 부르면 409
    process.env.BRAIN_CLAUDE_EXE = exe;
    const spawned = [];
    const li = createSetupAi({ appDir: dir, spawnFn: (f, a, o) => { spawned.push({ f, a, o }); return { on() {}, unref() {} }; } });
    assert.deepEqual(li.login(), { started: true });
    assert.deepEqual(spawned[0].a, ['auth', 'login']);
    assert.equal(spawned[0].o.detached, true);
    assert.equal(spawned[0].o.stdio, 'ignore');
    assert.throws(() => li.login(), (e) => e.status === 409);
  } finally {
    if (old === undefined) delete process.env.BRAIN_CLAUDE_EXE; else process.env.BRAIN_CLAUDE_EXE = old;
  }
});

test('T18 제안 다듬기: 엉망인 답도 규칙대로 자르고, JSON이 아니면 빈 목록과 안내', async () => {
  const many = Array.from({ length: 12 }, (_, i) => ({ name: `부서${i}/#`, summary: 'x'.repeat(300), route: 'r', role: { intro: 'i', duties: Array(12).fill('d'), steps: ['s'], rules: ['r'], report: 'p' }, units: [{ name: '하위[1]', summary: 's' }] }));
  const raw = { depts: [{ name: '비서실' }, { name: '개발부' }, ...many], note: '이유' };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-ai-'));
  const exe = path.join(dir, 'claude.exe');
  fs.writeFileSync(exe, '');
  const old = process.env.BRAIN_CLAUDE_EXE;
  process.env.BRAIN_CLAUDE_EXE = exe;
  try {
    const sent = [];
    const reply = (text) => ({ prompt, options }) => { sent.push({ prompt, options }); return (async function* () { yield { type: 'result', subtype: 'success', result: text, total_cost_usd: 0 }; })(); };
    const ai = createSetupAi({ appDir: dir, exec: async () => ({ code: 0, stdout: '{"loggedIn":true}' }), queryFn: reply(`답입니다\n${JSON.stringify(raw)}\n끝`) });
    const r = await ai.suggest('유튜브 요리 채널을 혼자 운영하고 주 2회 올려요.', { existing: ['개발부'], presetNames: ['대본부'], usedColors: ['#e06c75'], workdirOf: (n) => `D:\\B\\부서작업\\${n}` });
    assert.equal(r.depts.length, 8);
    assert.equal(r.note, '이유');
    assert.ok(r.depts.every((d) => !/[\\/:*?"<>|#[\]]/.test(d.name) && d.name.length <= 20));
    assert.ok(!r.depts.some((d) => d.name === '비서실' || d.name === '개발부'));
    assert.equal(r.depts[0].name, '부서0');
    assert.equal(r.depts[0].summary.length, 160);
    assert.equal(r.depts[0].role.duties.length, 8);
    assert.equal(r.depts[0].units[0].name, '하위1');
    assert.equal(r.depts[0].model, null);
    assert.equal(r.depts[0].workdir, 'D:\\B\\부서작업\\부서0');
    assert.equal(new Set(r.depts.map((d) => d.color)).size, 8);
    assert.ok(!r.depts.some((d) => d.color === '#e06c75'));
    assert.equal(sent[0].options.model, 'claude-sonnet-5-5');
    assert.deepEqual(sent[0].options.allowedTools, []);
    assert.match(sent[0].options.systemPrompt, /이미 있는 부서는 제안하지 않는다: 개발부/);
    assert.equal(sent[0].prompt, '사용자가 하는 일:\n유튜브 요리 채널을 혼자 운영하고 주 2회 올려요.');
    const junk = createSetupAi({ appDir: dir, exec: async () => ({ code: 0, stdout: '{"loggedIn":true}' }), queryFn: reply('JSON이 아닌 답') });
    assert.deepEqual(await junk.suggest('충분히 긴 하는 일 설명을 스무 자 넘게 적어요.'), { depts: [], note: '제안을 읽지 못했어요 — 다시 해 보거나 꾸러미에서 고르세요' });
    await assert.rejects(junk.suggest('짧음'), (e) => e.status === 400);
    const out = createSetupAi({ appDir: dir, exec: async () => ({ code: 1, stdout: '{"loggedIn":false}' }) });
    await assert.rejects(out.suggest('충분히 긴 하는 일 설명을 스무 자 넘게 적어요.'), (e) => e.status === 409);
    assert.deepEqual(refineSuggestion(null).depts, []);
  } finally {
    if (old === undefined) delete process.env.BRAIN_CLAUDE_EXE; else process.env.BRAIN_CLAUDE_EXE = old;
  }
});

test('T19 기본 모델: 상태의 defaultModel이 model 없는 부서의 세션에 쓰인다', async () => {
  const b = makeBrain();
  fs.mkdirSync(path.join(b.root, '.data'), { recursive: true });
  fs.writeFileSync(path.join(b.root, '.data', 'setup.json'), JSON.stringify({ version: 1, defaultModel: 'claude-sonnet-5-5' }));
  const queryFn = fakeQuery();
  const { srv, api } = await bootServer(b, { queryFn });
  try {
    await api('POST', '/api/tasks', { dept: '비정규직', instruction: '짧은 일' });
    await api('POST', '/api/tasks', { dept: '개발부', instruction: '코드 일' });
    for (let i = 0; i < 100 && queryFn.calls.length < 2; i++) await new Promise((r) => setTimeout(r, 20));
    const models = queryFn.calls.map((c) => c.options.model).sort();
    assert.deepEqual(models, ['claude-opus-5-5', 'claude-sonnet-5-5']);
    const m = await api('POST', '/api/setup/ai/model', { model: 'claude-haiku-5' });
    assert.equal(m.body.defaultModel, 'claude-haiku-5');
    assert.equal((await api('POST', '/api/setup/ai/model', { model: 'gpt-5' })).status, 400);
  } finally { srv.close(); }
});
