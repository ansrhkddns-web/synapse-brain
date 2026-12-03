// 처음 세팅: 상태 파일(setup.json)·처음 실행 판정·준비물 점검·꾸러미 읽기·역할 문서 조립과 풀기·관제실 칸·부서 계획/저장/되돌리기·폴더 목록.
// 보관함 문서를 고치는 저장은 늘 계획(dry) → 사람이 봄 → 지문(hash)과 함께 저장 두 번으로 나뉜다. 지우기는 휴지통으로만.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { StoreError, stamp } from './store.mjs';
import { checkVault, loadVault, parseVaultFile, splitFrontmatter } from './vault.mjs';
import { modelOk, modelHint } from './engines/models.mjs';

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const STEPS = ['start', 'ai', 'chief', 'depts', 'finish'];
// lock: 이름·삭제 잠금 / warn: 삭제는 경고 확인 뒤, 이름 잠금 / name: 이름만 잠금(꾸러미로 넣었을 때)
export const PROTECTED = {
  비서실: { level: 'lock', why: '지시를 부서로 나누고 하위 항목·공정을 관리하는 부서라 지우거나 이름을 바꿀 수 없어요' },
  비정규직: { level: 'lock', why: '부서를 못 가린 바깥 세션·코덱스 기록이 가는 곳이라 지우거나 이름을 바꿀 수 없어요' },
  스킬관리부: { level: 'warn', why: '지우면 배움 → 스킬 제안이 실패해요' },
  자원관리부: { level: 'warn', why: '지우면 지도의 PC 사용량 계기판이 안 떠요', units: ['PC사용량'] },
  경영지원실: { level: 'name', why: '이름을 바꾸면 세무달력이 안 떠요', units: ['재경부'] },
};
export const FIXED_ORDER = { 비서실: 1, 경영지원실: 90, 자원관리부: 97, 비정규직: 99 };
export const COLORS = ['#e06c75', '#be5046', '#e0703a', '#d19a66', '#e5c07b', '#c9a227', '#a3be8c', '#3ab07a', '#56b6c2', '#61afef', '#7c6cf0', '#c678dd'];
export const NAME_BAD = /[\\/:*?"<>|#[\]]/;   // store.mjs의 것과 같다
const ROLE_HEADS = { duties: ['맡는 일', '하는 일'], steps: ['일하는 순서'], rules: ['지킬 것'], report: ['결과 보고'] };
const ROLE_TITLE = { duties: '맡는 일', steps: '일하는 순서', rules: '지킬 것', report: '결과 보고' };
const MODEL_RE = /^claude-[a-z0-9.-]{3,60}$/;
const COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const RECORD_TYPES = new Set(['작업', '결정', '보고서', '일지']);
const STATE_MAX = 64 * 1024;
const LIMIT = { depts: 60, body: 20_000, units: 30, match: 30 };

const pad = (n) => String(n).padStart(2, '0');
const backupStamp = (d) => `${pad(d.getFullYear() % 100)}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
const sha1 = (s) => crypto.createHash('sha1').update(s).digest('hex');
const oneLine = (s) => String(s ?? '').replace(/\s*\r?\n\s*/g, ' ').trim();
const readText = (p) => { try { return fs.readFileSync(p, 'utf8'); } catch { return null; } };
const posix = (p) => p.split(path.sep).join('/');

function writeAtomic(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
}

// ── 경로 자리표시 ──

// 설치판 문서의 {{BRAIN}}·{{WORK}}·{{HOME}}를 실제 경로로 채우고, 빈 보관함 폴더를 만든다 → 채운 파일 수
export function fillPlaceholders({ brain, work, home = os.homedir(), vault = path.join(brain, 'vault') }) {
  let n = 0;
  const fill = (p) => {
    if (!fs.existsSync(p)) return;
    if (fs.statSync(p).isDirectory()) { for (const c of fs.readdirSync(p)) fill(path.join(p, c)); return; }
    if (!/\.(md|ya?ml|json)$/i.test(p)) return;
    const s = fs.readFileSync(p, 'utf8');
    const t = s.replaceAll('{{BRAIN}}', brain).replaceAll('{{WORK}}', work).replaceAll('{{HOME}}', home);
    if (t !== s) { fs.writeFileSync(p, t); n++; }
  };
  for (const d of [vault, path.join(brain, '예시'), path.join(brain, '부서작업'), path.join(brain, 'README.md'), path.join(brain, 'app', 'README.md')]) fill(d);
  for (const d of ['작업', '결정', '보고서', '일지', '기억/카드', '지표', '템플릿']) fs.mkdirSync(path.join(vault, d), { recursive: true });
  fs.mkdirSync(path.join(brain, '부서작업', '스킬관리부'), { recursive: true });   // 스킬관리부 workdir (스킬 수집 결과)
  return n;
}

// 글 안의 작업 루트만 바꾼다. 설치 폴더가 작업 루트 아래라도 깨지지 않게 설치 폴더 경로를 먼저 표식으로 숨긴다
export function swapRoot(text, brain, oldRoot, newRoot) {
  if (!oldRoot || oldRoot === newRoot || !text.includes(oldRoot)) return text;
  const MARK = '\u0000BRAIN\u0000';
  return text.split(brain).join(MARK).split(oldRoot).join(newRoot).split(MARK).join(brain);
}

// ── 역할 문서 ──

const listItem = (s) => oneLine(s).replace(/^(?:[-*]|\d+\.)\s+/, '');

export function composeRole(name, role = {}) {
  const out = [`# ${name}`];
  const intro = String(role.intro ?? '').trim();
  if (intro) out.push(intro);
  for (const k of ['duties', 'steps', 'rules']) {
    const items = (role[k] ?? []).map(listItem).filter(Boolean);
    if (items.length) out.push(`## ${ROLE_TITLE[k]}`, items.map((x, i) => (k === 'steps' ? `${i + 1}. ${x}` : `- ${x}`)).join('\n'));
  }
  const report = String(role.report ?? '').trim();
  if (report) out.push(`## ${ROLE_TITLE.report}`, report);
  const extra = String(role.extra ?? '').trim();
  if (extra) out.push(extra);
  return `${out.join('\n\n')}\n`;
}

export function parseRole(body) {
  const lines = String(body ?? '').replace(/\r\n/g, '\n').split('\n');
  const h1 = lines.findIndex((l) => /^# /.test(l));
  if (h1 >= 0 && lines.slice(0, h1).every((l) => !l.trim())) lines.splice(0, h1 + 1);
  const role = { intro: '', duties: [], steps: [], rules: [], report: '', extra: '' };
  let nonList = false;
  const first = lines.findIndex((l) => /^## /.test(l));
  role.intro = (first < 0 ? lines : lines.slice(0, first)).join('\n').trim();
  const extra = [];
  const seen = new Set();
  let fence = false;
  // ## 머리말마다 나눈다 (코드 울타리 안은 머리말로 보지 않는다)
  const sections = [];
  if (first >= 0) {
    for (let i = first; i < lines.length; i++) {
      if (/^\s*(```|~~~)/.test(lines[i])) fence = !fence;
      if (!fence && /^## /.test(lines[i])) sections.push({ head: lines[i].slice(3).trim(), raw: [lines[i]], lines: [] });
      else { sections.at(-1).raw.push(lines[i]); sections.at(-1).lines.push(lines[i]); }
    }
  }
  for (const s of sections) {
    const key = Object.keys(ROLE_HEADS).find((k) => ROLE_HEADS[k].includes(s.head));
    if (!key || seen.has(key)) { extra.push(s.raw.join('\n').trim()); continue; }
    seen.add(key);
    if (key === 'report') { role.report = s.lines.join('\n').trim(); continue; }
    for (const l of s.lines) {
      if (!l.trim()) continue;
      const m = l.match(/^(?:[-*]|\d+\.)\s+(.*)$/);
      if (m) role[key].push(m[1].trim());
      else nonList = true;
    }
  }
  role.extra = extra.join('\n\n');
  return { role, structured: !role.extra && !nonList };
}

// ── 칸 갈아 끼우기 ──

// heading 줄부터 다음 ## 앞까지를 block으로. 없으면 before(머리말 앞부분)로 시작하는 줄 앞에, 그것도 없으면 끝에
export function replaceSection(text, heading, block, before = null) {
  const lines = text.split('\n');
  const blockLines = block.replace(/\s+$/, '').split('\n');
  const start = lines.findIndex((l) => l.trimEnd() === heading);
  if (start >= 0) {
    let end = lines.findIndex((l, i) => i > start && /^## /.test(l));
    if (end < 0) end = lines.length;
    return [...lines.slice(0, start), ...blockLines, '', ...lines.slice(end)].join('\n');
  }
  const at = before ? lines.findIndex((l) => l.startsWith(before)) : -1;
  if (at >= 0) return [...lines.slice(0, at), ...blockLines, '', ...lines.slice(at)].join('\n');
  return `${text.replace(/\s*$/, '')}\n\n${blockLines.join('\n')}\n`;
}

// 비서실 규칙의 '부서 고르는 기준' 표를 최종 부서 목록으로 다시 쓴다 → { text, warning }
export function rewriteRouting(text, depts) {
  const lines = text.split('\n');
  const h = lines.findIndex((l) => l.trim() === '## 부서 고르는 기준');
  let tStart = -1, tEnd = -1;
  if (h >= 0) {
    for (let i = h + 1; i < lines.length && !/^## /.test(lines[i]); i++) {
      if (lines[i].trimStart().startsWith('|')) { tStart = i; break; }
    }
    if (tStart >= 0) { tEnd = tStart; while (tEnd < lines.length && lines[tEnd].trimStart().startsWith('|')) tEnd++; }
  }
  const now = new Map();
  if (tStart >= 0) {
    for (const l of lines.slice(tStart + 2, tEnd)) {
      const cells = l.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
      if (cells.length >= 2) now.set(cells.at(-1), cells.slice(0, -1).join(' · '));
    }
  }
  const rows = [...depts].sort((a, b) => a.order - b.order).map((d) => {
    const left = oneLine(d.route || now.get(d.name) || d.summary || d.name).replace(/\|/g, '·');
    return `| ${left} | ${d.name} |`;
  });
  const table = ['| 내용 | 부서 |', '|---|---|', ...rows];
  if (tStart >= 0) return { text: [...lines.slice(0, tStart), ...table, ...lines.slice(tEnd)].join('\n'), warning: null };
  const block = `## 부서 고르는 기준\n\n${table.join('\n')}`;
  if (h >= 0) {
    // 머리말은 있는데 표가 없다 — 머리말 바로 아래에
    return { text: [...lines.slice(0, h + 1), '', ...table, ...lines.slice(h + 1)].join('\n'), warning: "'부서 고르는 기준' 표를 못 찾아 새로 넣었어요" };
  }
  return { text: replaceSection(text, '## 부서 고르는 기준', block, '## 지킬 것'), warning: "'부서 고르는 기준' 머리말을 못 찾아 새로 넣었어요" };
}

// 관제실 문서의 '거느리는 부서' 목록을 다시 쓴다
export function rewriteRoster(text, depts) {
  const rows = [...depts].sort((a, b) => a.order - b.order)
    .map((d) => `- [[부서:${d.name}|${pad(d.order)} ${d.name}]]${d.summary ? ` — ${oneLine(d.summary)}` : ''}`);
  const lines = text.split('\n');
  const h = lines.findIndex((l) => l.trim() === '## 거느리는 부서');
  if (h < 0) return replaceSection(text, '## 거느리는 부서', `## 거느리는 부서\n\n${rows.join('\n')}`, '## 공통 기록');
  let s = -1;
  for (let i = h + 1; i < lines.length && !/^## /.test(lines[i]); i++) if (lines[i].startsWith('- ')) { s = i; break; }
  if (s < 0) return [...lines.slice(0, h + 1), '', ...rows, ...lines.slice(h + 1)].join('\n');
  let e = s;
  while (e < lines.length && lines[e].startsWith('- ')) e++;
  return [...lines.slice(0, s), ...rows, ...lines.slice(e)].join('\n');
}

// 줄 단위 차이 (바뀐 곳 앞뒤 2줄 포함)
export function diffLines(before, after, context = 2) {
  const a = String(before ?? '').split('\n'), b = String(after ?? '').split('\n');
  const n = a.length, m = b.length;
  const L = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = a[i] === b[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const all = [];
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) { all.push({ op: ' ', text: a[i] }); i++; j++; }
    else if (L[i + 1][j] >= L[i][j + 1]) all.push({ op: '-', text: a[i++] });
    else all.push({ op: '+', text: b[j++] });
  }
  while (i < n) all.push({ op: '-', text: a[i++] });
  while (j < m) all.push({ op: '+', text: b[j++] });
  const keep = new Set();
  all.forEach((x, k) => { if (x.op !== ' ') for (let d = -context; d <= context; d++) keep.add(k + d); });
  return all.filter((_, k) => keep.has(k));
}

// ── 경로 검증 ──

// 통과면 null, 아니면 까닭. pick: 부서가 일할 폴더로 고를 때(시스템 폴더 거부), mustExist: 없으면 거부
export function dirProblem(p, { pick = false, home = os.homedir(), mustExist = false, platform = process.platform, allowUnder = [] } = {}) {
  if (typeof p !== 'string' || p.length < 3 || p.length > 240) return '경로는 3~240자여야 해요';
  if (/[\0\r\n]/.test(p)) return '경로에 쓸 수 없는 글자가 있어요';
  const win = platform === 'win32';
  const P = win ? path.win32 : path.posix;
  if (win && (p.startsWith('\\\\') || p.startsWith('//'))) return '네트워크 경로(\\\\서버\\공유)는 쓸 수 없어요';
  if (!P.isAbsolute(p) || P.normalize(p) !== p) return '절대 경로를 그대로 적어 주세요';
  if (win && !/^[A-Za-z]:\\/.test(p)) return '드라이브 문자(C:\\)로 시작해야 해요';
  const segs = (win ? p.slice(3) : p.slice(1)).split(win ? '\\' : '/');
  for (const [k, s] of segs.entries()) {
    if (s === '' && k === segs.length - 1) continue;
    if (s === '..' || s === '.' || s === '') return '경로에 . 이나 .. 조각이 있어요';
    if (/[<>:"|?*]/.test(s)) return `쓸 수 없는 글자가 있어요: ${s}`;
    if (/[. ]$/.test(s)) return `이름 끝이 점이나 빈칸이에요: ${s}`;
  }
  if (pick) {
    const low = p.replace(/[\\/]+$/, '').toLowerCase();
    if (win && /^[a-z]:$/.test(low)) return '드라이브 뿌리는 부서가 일할 폴더로 쓸 수 없는 곳이에요';
    const bad = ['C:\\Windows', 'C:\\Program Files', 'C:\\Program Files (x86)', 'C:\\ProgramData', P.join(home, 'AppData'), P.join(home, '.claude'), P.join(home, '.codex')]
      .map((x) => x.toLowerCase());
    const under = (b) => low === b || low.startsWith(`${b}${win ? '\\' : '/'}`);
    // 설치 폴더 안(부서작업 등)은 어디에 설치했든 괜찮다 (임시 폴더에 푼 시험 사본도)
    const inside = allowUnder.some((a) => a && under(String(a).replace(/[\\/]+$/, '').toLowerCase()));
    if (!inside && bad.some(under)) return '부서가 일할 폴더로 쓸 수 없는 곳이에요';
  }
  let st = null;
  try { st = fs.statSync(p); } catch { /* 없음 */ }
  if (st && !st.isDirectory()) return '폴더가 아니라 파일이에요';
  if (!st && mustExist) return '없는 폴더예요';
  return null;
}
export function safeDir(p, opts) {
  const why = dirProblem(p, opts);
  if (why) throw new StoreError(why, 400);
  return p;
}

// ── 휴지통 ──

const TRASH_PS1 = path.join(APP, 'scripts', 'trash.ps1');
// Windows는 trash.ps1(휴지통), 그 밖은 <brain>/.휴지통/<stamp>/로 옮긴다
export function systemTrash({ brainDir, now = () => new Date() } = {}) {
  return (p) => new Promise((resolve, reject) => {
    if (process.platform !== 'win32') {
      try {
        const dir = path.join(brainDir, '.휴지통', backupStamp(now()));
        fs.mkdirSync(dir, { recursive: true });
        fs.renameSync(p, path.join(dir, path.basename(p)));
        resolve();
      } catch (e) { reject(e); }
      return;
    }
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', TRASH_PS1, '-Path', p], { windowsHide: true, timeout: 30_000 }, (err, _o, stderr) => {
      if (err) reject(new Error(`휴지통으로 못 보냄: ${p} — ${String(stderr || err.message).trim().slice(0, 200)}`));
      else resolve();
    });
  });
}

// ── 본체 ──

export function createSetup({
  root, brainDir, setupDir, store,
  home = os.homedir(),
  exampleDir = path.join(brainDir, '예시'),
  presetFile = path.join(APP, 'presets', 'packs.yaml'),
  appDir = APP,
  now = () => new Date(),
  trash = null,
}) {
  const stateFile = path.join(setupDir, 'setup.json');
  const backupRoot = path.join(setupDir, 'setup-backup');
  const toTrash = trash ?? systemTrash({ brainDir, now });
  const allowUnder = [brainDir];
  const vaultAbs = (rel) => path.join(root, ...rel.split('/'));

  // ── 상태 ──
  const defaults = () => ({
    version: 1, startedAt: null, step: 'start',
    done: Object.fromEntries(STEPS.map((s) => [s, false])), skipped: [],
    completedAt: null, dismissedAt: null, nudge: true, workRoot: null, defaultModel: null,
    hooksBySetup: false, lastApply: null, draft: {},
    // 멀티 엔진: engine = 기본 엔진 id(없으면 Claude), engines.<id> = { model, access, verifiedAt, noticed }
    engine: null, engines: {},
  });
  function readState() {
    const raw = readText(stateFile);
    if (raw == null) return defaults();
    try {
      const j = JSON.parse(raw);
      const d = defaults();
      return { ...d, ...j, done: { ...d.done, ...(j.done ?? {}) }, draft: j.draft && typeof j.draft === 'object' ? j.draft : {}, engines: j.engines && typeof j.engines === 'object' && !Array.isArray(j.engines) ? j.engines : {} };
    } catch { return defaults(); }
  }
  function writeState(s) {
    const text = `${JSON.stringify(s, null, 2)}\n`;
    if (Buffer.byteLength(text) > STATE_MAX) throw new StoreError('세팅 상태가 64KB를 넘었어요', 400);
    writeAtomic(stateFile, text);
    return s;
  }
  // 서버 안에서 쓰는 고치기 (칸 제한 없음)
  function updateState(fn) {
    const s = readState();
    if (!s.startedAt) s.startedAt = stamp(now());
    // 기록이 이미 있는 보관함에서 처음 상태 파일이 생기면 "다시 보기"다 — 처음 실행으로 바뀌어 첫 화면이 세팅으로 넘어가면 안 된다
    if (!fs.existsSync(stateFile) && recordCount() > 0) s.revisit = true;
    fn(s);
    return writeState(s);
  }
  // 화면이 보내는 고치기: 준 칸만 덮고, draft는 한 단계 깊이로 합친다
  function patchState(patch = {}) {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new StoreError('고칠 칸이 없어요');
    if (Buffer.byteLength(JSON.stringify(patch)) > STATE_MAX) throw new StoreError('세팅 상태가 64KB를 넘었어요', 400);
    return updateState((s) => {
      if (patch.step !== undefined) {
        if (!STEPS.includes(patch.step)) throw new StoreError(`step은 ${STEPS.join('·')} 중 하나`);
        s.step = patch.step;
      }
      if (patch.done !== undefined) {
        if (!patch.done || typeof patch.done !== 'object') throw new StoreError('done은 단계 → 참·거짓');
        for (const [k, v] of Object.entries(patch.done)) if (STEPS.includes(k)) s.done[k] = !!v;
      }
      if (patch.skipped !== undefined) {
        if (!Array.isArray(patch.skipped)) throw new StoreError('skipped는 단계 목록');
        s.skipped = [...new Set(patch.skipped.filter((x) => STEPS.includes(x)))];
      }
      if (patch.draft !== undefined) {
        if (!patch.draft || typeof patch.draft !== 'object' || Array.isArray(patch.draft)) throw new StoreError('draft는 객체');
        s.draft = { ...s.draft, ...patch.draft };
      }
      if (patch.nudge !== undefined) s.nudge = !!patch.nudge;
    });
  }
  const dismiss = () => updateState((s) => { s.dismissedAt = stamp(now()); });
  const complete = () => updateState((s) => { s.completedAt = stamp(now()); s.done.finish = true; s.step = 'finish'; });
  function setModel(model) {
    if (model != null && !MODEL_RE.test(String(model))) throw new StoreError('모델 이름은 claude-로 시작하는 영문·숫자·점·빼기 3~60자');
    return updateState((s) => { s.defaultModel = model ?? null; }).defaultModel;
  }
  // ── 멀티 엔진 칸 (화면이 PUT /state로는 못 고친다 — 전용 경로만) ──
  const ENGINE_IDS = ['claude', 'codex', 'agy'];
  const ACCESS = ['read', 'workspace', 'full'];
  const engineCheck = (id) => { if (!ENGINE_IDS.includes(id)) throw new StoreError(`모르는 엔진: ${String(id).slice(0, 20)}`, 400); };
  const slot = (st, id) => (st.engines[id] = st.engines[id] && typeof st.engines[id] === 'object' ? st.engines[id] : {});
  function setEngine(id) {
    if (id != null) engineCheck(id);
    return updateState((st) => { st.engine = id ?? null; }).engine;
  }
  // Claude는 예전 defaultModel 칸, 다른 엔진은 engines.<id>.model (null = CLI 기본값)
  function setEngineModel(engine, model) {
    if (!engine || engine === 'claude') return setModel(model);
    engineCheck(engine);
    if (model != null && !modelOk(engine, String(model))) throw new StoreError(`모델 이름은 ${modelHint(engine)}`);
    return updateState((st) => { slot(st, engine).model = model ?? null; }).engines[engine].model;
  }
  function setAccess(engine, access) {
    engineCheck(engine);
    if (engine === 'claude') throw new StoreError('Claude는 권한 결정 카드로 묻는다 — 쓰기 범위 칸이 없어요');
    if (!ACCESS.includes(access)) throw new StoreError(`쓰기 범위는 ${ACCESS.join('·')} 중 하나`);
    return updateState((st) => { slot(st, engine).access = access; }).engines[engine].access;
  }
  const markVerified = (engine) => { engineCheck(engine); return updateState((st) => { slot(st, engine).verifiedAt = stamp(now()).slice(0, 10); }); };
  const markNoticed = (engine) => { engineCheck(engine); return updateState((st) => { slot(st, engine).noticed = true; }); };

  function setHooksBySetup(on) { return updateState((s) => { s.hooksBySetup = !!on; }); }

  const workRootOf = (s = readState()) => s.workRoot || path.dirname(brainDir);

  // ── 판정 ──
  // 틀(템플릿/)의 작업·결정 문서는 기록이 아니다
  const recordCount = () => store.files().filter((f) => RECORD_TYPES.has(f.data?.type) && !String(f.rel ?? '').startsWith('템플릿/')).length;
  function hasPlaceholders() {
    const rels = ['CLAUDE.md', ...store.files().filter((f) => /^부서\/[^/]+\/규칙\.md$/.test(f.rel)).map((f) => f.rel)];
    return rels.some((rel) => /\{\{(BRAIN|WORK|HOME)\}\}/.test(readText(vaultAbs(rel)) ?? ''));
  }
  function status() {
    const exists = fs.existsSync(stateFile);
    const state = readState();
    const records = recordCount();
    let mode;
    if (!exists) mode = records ? 'existing' : 'fresh';
    else if (state.completedAt) mode = 'done';
    else if (state.dismissedAt) mode = 'later';
    else if (state.revisit) mode = 'existing';   // 쓰던 보관함에서 세팅을 열어 본 것
    else mode = 'resume';
    return {
      firstRun: mode === 'fresh' || mode === 'resume', mode, state, records,
      depts: store.depts().length, placeholders: hasPlaceholders(),
      paths: { brain: brainDir, vault: root, workRoot: workRootOf(state) },
      platform: process.platform,
    };
  }

  function preflight() {
    const nodeMajor = Number(process.versions.node.split('.')[0]);
    const placeholders = hasPlaceholders();
    let vaultErrors = [];
    try { vaultErrors = checkVault({ root, files: store.files() }).errors; } catch (e) { vaultErrors = [e.message]; }
    return [
      { key: 'os', label: '운영체제', ok: process.platform === 'win32', value: `${process.platform} ${os.release()}`, hint: '사용량 계기판·자동 시작·트레이는 Windows에서만 돼요. 나머지는 됩니다' },
      { key: 'node', label: 'Node.js', ok: nodeMajor >= 22, value: process.versions.node, hint: 'Node.js 22 이상을 설치하세요' },
      { key: 'packages', label: '패키지', ok: fs.existsSync(path.join(appDir, 'node_modules', 'yaml')), value: path.join(appDir, 'node_modules'), hint: `npm ci --prefix "${appDir}"` },
      { key: 'dist', label: '화면 빌드본', ok: fs.existsSync(path.join(appDir, 'web', 'dist', 'index.html')), value: path.join(appDir, 'web', 'dist'), hint: '화면 빌드본이 없어요 — app/web에서 npm run build' },
      { key: 'vault', label: '보관함 형식', ok: vaultErrors.length === 0, value: `오류 ${vaultErrors.length}`, hint: vaultErrors.slice(0, 5).join('\n'), errors: vaultErrors.slice(0, 50) },
      { key: 'paths', label: '경로 채우기', ok: !placeholders, value: placeholders ? '자리표시가 남음' : '채워짐', hint: '3단계 관제실에서 작업 루트를 정하면 채워져요' },
    ];
  }

  // ── 꾸러미 ──
  function resolveWorkdir(mark, name, workRoot = workRootOf()) {
    const w = String(mark ?? '').trim();
    if (w === '@부서작업' || w === '@고르기') return path.join(brainDir, '부서작업', name);
    if (w === '@작업루트') return workRoot;
    if (w === '@보관함') return root;
    return w;
  }
  const workdirOf = (name) => resolveWorkdir('@부서작업', name);
  function presets() {
    let y;
    try { y = parseYaml(fs.readFileSync(presetFile, 'utf8')); } catch (e) { return { version: null, colors: COLORS, depts: {}, packs: [], error: `부서 꾸러미를 읽지 못함: ${e.message.split('\n')[0]}` }; }
    const workRoot = workRootOf();
    const depts = {};
    for (const [name, d] of Object.entries(y?.depts ?? {})) depts[name] = { ...d, name, workdirPath: resolveWorkdir(d.workdir, name, workRoot) };
    return { version: y?.version ?? null, colors: COLORS, depts, packs: y?.packs ?? [] };
  }

  // ── 부서 목록 ──
  const recordsOf = (name) => store.files().filter((f) => f.data?.dept === name && !String(f.rel ?? '').startsWith('템플릿/') && ['작업', '결정', '보고서', '기억카드'].includes(f.data?.type)).length;
  function routingMap() {
    const text = readText(vaultAbs('부서/비서실/규칙.md')) ?? '';
    const map = new Map();
    const lines = text.split('\n');
    const h = lines.findIndex((l) => l.trim() === '## 부서 고르는 기준');
    if (h < 0) return map;
    let inTable = false;
    for (let i = h + 1; i < lines.length && !/^## /.test(lines[i]); i++) {
      const l = lines[i].trim();
      if (!l.startsWith('|')) { if (inTable) break; continue; }
      inTable = true;
      const cells = l.replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
      if (cells.length >= 2 && !/^-+$/.test(cells[0]) && cells.at(-1) !== '부서') map.set(cells.at(-1), cells.slice(0, -1).join(' · '));
    }
    return map;
  }
  function listDepts() {
    const routes = routingMap();
    return store.depts().map((d) => {
      const raw = readText(d.file);
      const body = raw != null ? (splitFrontmatter(raw)?.body ?? '') : d.rules;
      const { role, structured } = parseRole(body);
      return {
        name: d.name, order: d.order ?? null, summary: d.summary ?? '', color: d.color ?? null, model: d.model ?? null, engine: d.engine ?? null,
        workdir: d.workdir ?? '', match: Array.isArray(d.match) ? d.match : [], route: routes.get(d.name) ?? d.summary ?? '',
        role, structured, body,
        units: store.units(d.name).map((u) => ({ name: u.name, summary: u.summary ?? '' })),
        records: recordsOf(d.name), protect: PROTECTED[d.name] ?? null, exists: true,
      };
    });
  }

  // ── 관제실 칸 ──
  const TONES = { '존댓말·짧게': '존댓말로 짧고 분명하게 쓴다', '존댓말·자세히': '존댓말로 근거와 함께 자세히 쓴다', '반말·짧게': '반말로 짧게 쓴다' };
  const LANG_LINE = /^- 모든 글은 (.+)로 쓴다\. 코드·파일명·고유명사만 원래 언어로\.$/m;
  function cleanProfile(p = {}) {
    const take = (k, max, multi = false) => {
      const v = String(p?.[k] ?? '').replace(/\r\n/g, '\n').trim();
      const s = multi ? v : oneLine(v);
      if (s.length > max) throw new StoreError(`${k}는 ${max}자까지 (지금 ${s.length}자)`);
      return s;
    };
    return { callName: take('callName', 60), about: take('about', 600, true), language: take('language', 30) || '한국어', tone: take('tone', 30) || '존댓말·짧게' };
  }
  function chiefTexts(profile, workRoot) {
    const s = readState();
    // 자리표시가 남았으면 새 루트로 채우기만 한다 (채운 뒤 또 바꾸면 루트가 두 번 붙는다)
    const filling = hasPlaceholders();
    const oldRoot = filling ? workRoot : workRootOf(s);
    const fill = (t) => t.replaceAll('{{BRAIN}}', brainDir).replaceAll('{{WORK}}', workRoot).replaceAll('{{HOME}}', home);
    const warnings = [];
    const aboutLines = profile.about ? profile.about.split('\n').map((l) => l.trim()).filter(Boolean) : [];
    const claudeBlock = [
      '## 사용자와 말투', '',
      ...(profile.callName ? [`- 사용자를 「${profile.callName}」이라고 부른다.`] : []),
      ...(aboutLines.length ? [`- 사용자가 하는 일: ${aboutLines[0]}`, ...aboutLines.slice(1).map((l) => `  ${l}`)] : []),
      `- 글은 ${profile.language}로, ${TONES[profile.tone] ?? profile.tone}.`,
      `- 작업 루트 폴더는 \`${workRoot}\`이다. 새 결과물은 \`${path.join(brainDir, '부서작업')}\\<부서>\\\`에 둔다.`,
    ].join('\n');
    const chiefBlock = [
      '## 사용자', '',
      ...(profile.callName ? [`- 호칭: ${profile.callName}`] : []),
      ...(aboutLines.length ? [`- 하는 일: ${aboutLines.join(' ').slice(0, 200)}`] : []),
      `- 작업 루트: \`${workRoot}\``,
      `- 말: ${profile.language} · ${profile.tone}`,
    ].join('\n');
    const files = [];
    const c0 = readText(vaultAbs('CLAUDE.md'));
    if (c0 == null) warnings.push('vault/CLAUDE.md가 없어요');
    else {
      let t = swapRoot(fill(c0), brainDir, oldRoot, workRoot);
      if (LANG_LINE.test(t)) t = t.replace(LANG_LINE, `- 모든 글은 ${profile.language}로 쓴다. 코드·파일명·고유명사만 원래 언어로.`);
      else if (profile.language !== '한국어') warnings.push("vault/CLAUDE.md에 '모든 글은 한국어로 쓴다' 줄이 없어 쓰는 말 줄은 그대로 둬요");
      t = replaceSection(t, '## 사용자와 말투', claudeBlock, '## 지킬 것');
      files.push({ rel: 'CLAUDE.md', before: c0, after: t });
    }
    const b0 = readText(vaultAbs('비서실장.md'));
    if (b0 == null) warnings.push('vault/비서실장.md가 없어요');
    else files.push({ rel: '비서실장.md', before: b0, after: replaceSection(fill(b0), '## 사용자', chiefBlock, '## 거느리는 부서') });
    // 작업 루트를 그대로 작업 폴더로 쓰던 부서(@작업루트)는 새 루트로 따라간다
    if (oldRoot && oldRoot.toLowerCase() !== workRoot.toLowerCase()) {
      const same = (a) => String(a ?? '').replace(/[\\/]+$/, '').toLowerCase() === oldRoot.replace(/[\\/]+$/, '').toLowerCase();
      for (const d of store.depts()) {
        if (!same(d.workdir)) continue;
        if (!d.file) continue;
        const rel = posix(path.relative(root, d.file));
        const t0 = readText(d.file);
        const f = t0 != null ? splitFrontmatter(t0) : null;
        if (!f || !/^workdir:.*$/m.test(f.yaml)) continue;
        const line = stringifyYaml({ workdir: workRoot }, { lineWidth: 0 }).trimEnd();
        files.push({ rel, before: t0, after: t0.replace(f.yaml, f.yaml.replace(/^workdir:.*$/m, () => line)) });
      }
    }
    return { files, warnings, oldRoot, filling };
  }
  const chiefHash = (files) => sha1(files.map((f) => `${f.rel}\n${f.before}`).join('\n\u0001'));
  function planChief(profileIn, workRootIn) {
    const profile = cleanProfile(profileIn);
    const workRoot = safeDir(String(workRootIn ?? workRootOf()), { home });
    const { files, warnings } = chiefTexts(profile, workRoot);
    return {
      files: files.map((f) => ({ rel: f.rel, before: f.before, after: f.after, lines: diffLines(f.before, f.after) })),
      warnings, hash: chiefHash(files),
    };
  }
  function applyChief(profileIn, workRootIn, hash) {
    const profile = cleanProfile(profileIn);
    const workRoot = safeDir(String(workRootIn ?? workRootOf()), { home });
    return store.batch(() => {
      const plan = chiefTexts(profile, workRoot);
      if (chiefHash(plan.files) !== hash) throw new StoreError('문서가 그 사이 바뀌었어요. 다시 확인해 주세요.', 409);
      // 고치기 전 사본 (되돌리기 대상은 아니다 — manifest 없음)
      const bdir = path.join(backupRoot, `${backupStamp(now())}-chief`);
      for (const f of plan.files) writeAtomic(path.join(bdir, 'vault', f.rel), f.before);
      // 자리표시가 남았으면 채우고, 루트가 바뀌었으면 두 문서의 루트를 바꾼다
      if (plan.filling) fillPlaceholders({ brain: brainDir, work: workRoot, home, vault: root });
      if (plan.oldRoot !== workRoot) {
        const readme = path.join(brainDir, '부서작업', 'README.md');
        const t = readText(readme);
        if (t != null) { const n = swapRoot(t, brainDir, plan.oldRoot, workRoot); if (n !== t) writeAtomic(readme, n); }
      }
      for (const f of plan.files) writeAtomic(vaultAbs(f.rel), f.after);
      store.invalidate();
      updateState((s) => { s.workRoot = workRoot; s.draft = { ...s.draft, chief: profile }; s.done.chief = true; });
      const check = checkVault(loadVault(root));
      return { ok: true, changed: plan.files.map((f) => f.rel), check: { errors: check.errors.length, warnings: check.warnings.length } };
    });
  }

  // ── 부서 계획 ──
  function buildPlan(input = {}) {
    if (!input || typeof input !== 'object') throw new StoreError('계획할 부서가 없어요');
    const list = Array.isArray(input.depts) ? input.depts : [];
    const remove = Array.isArray(input.remove) ? [...new Set(input.remove.map((x) => String(x).trim()).filter(Boolean))] : [];
    if (list.length > LIMIT.depts) throw new StoreError(`부서는 ${LIMIT.depts}개까지`, 400);
    const createDirs = input.createDirs !== false;
    const company = String(input.company ?? '').trim();
    const errors = [], warnings = [], confirms = [];
    const state = readState();
    const workRoot = workRootOf(state);
    const existing = new Map(store.depts().map((d) => [d.name, d]));
    const presetDepts = (() => { try { return presets().depts; } catch { return {}; } })();

    // 1. 검사
    const seen = new Set();
    const items = [];
    for (const [i, d] of list.entries()) {
      if (!d || typeof d !== 'object') { errors.push(`${i + 1}번째 부서: 형식이 이상해요`); continue; }
      const name = String(d.name ?? '').trim();
      const tag = name || `${i + 1}번째 부서`;
      const errBefore = errors.length;
      if (!name) errors.push(`${tag}: 이름이 비었어요`);
      else if (NAME_BAD.test(name)) errors.push(`${tag}: 이름에 쓸 수 없는 글자가 있어요 (\\ / : * ? " < > | # [ ])`);
      else if (name.length > 40) errors.push(`${tag}: 이름은 40자까지`);
      else if (/[. ]$/.test(name)) errors.push(`${tag}: 이름 끝이 점이나 빈칸이에요`);
      if (seen.has(name)) errors.push(`${tag}: 같은 이름의 부서가 둘이에요`);
      seen.add(name);
      if (d.from != null && String(d.from) !== name) errors.push(`${tag}: 이름 바꾸기는 아직 안 돼요 — 새 부서를 만들고 옛 부서를 쓰지 않음으로`);
      if (remove.includes(name)) errors.push(`${tag}: 지울 부서와 남길 부서에 함께 들어 있어요`);
      const cur = existing.get(name) ?? null;
      const keep = !!d.keep && !!cur;
      const it = { name, cur, keep, src: d };
      items.push(it);
      if (keep) {
        // 그대로 둘 부서도 엔진은 바꿀 수 있다 (화면은 늘 engine: null|id를 보낸다)
        it.engine = d.engine === undefined ? (cur.engine ?? null) : (d.engine == null || d.engine === '' ? null : String(d.engine));
        if (it.engine != null && !ENGINE_IDS.includes(it.engine)) errors.push(`${tag}: 엔진은 claude·codex·agy 중 하나`);
        continue;
      }
      if (d.body != null && String(d.body).length > LIMIT.body) throw new StoreError(`${tag}: 본문은 ${LIMIT.body}자까지`, 400);
      const units = Array.isArray(d.units) ? d.units : [];
      if (units.length > LIMIT.units) throw new StoreError(`${tag}: 하위 항목은 ${LIMIT.units}개까지`, 400);
      const match = Array.isArray(d.match) ? d.match : [];
      if (match.length > LIMIT.match) throw new StoreError(`${tag}: match는 ${LIMIT.match}줄까지`, 400);
      it.summary = oneLine(d.summary).slice(0, 200);
      it.route = oneLine(d.route).slice(0, 200);
      it.color = String(d.color ?? '');
      if (!COLOR_RE.test(it.color)) errors.push(`${tag}: 색은 #RRGGBB 모양이어야 해요`);
      // engine: null(기본 엔진) | claude | codex | agy. 모델은 그 엔진(없으면 기본 엔진) 규칙으로 본다
      it.engine = d.engine == null || d.engine === '' ? null : String(d.engine);
      if (it.engine != null && !ENGINE_IDS.includes(it.engine)) errors.push(`${tag}: 엔진은 claude·codex·agy 중 하나`);
      it.model = d.model == null || d.model === '' ? null : String(d.model);
      {
        const eng = it.engine ?? state.engine ?? 'claude';
        if (it.model != null && eng === 'claude' && !MODEL_RE.test(it.model)) errors.push(`${tag}: 모델 이름이 이상해요 (claude-…)`);
        else if (it.model != null && eng !== 'claude' && ENGINE_IDS.includes(eng) && !modelOk(eng, it.model)) errors.push(`${tag}: 모델 이름이 이상해요 (${modelHint(eng)})`);
      }
      it.workdir = resolveWorkdir(d.workdir, name, workRoot);
      const why = dirProblem(it.workdir, { pick: true, home, allowUnder });
      if (why) errors.push(`${tag}: 작업 폴더 — ${why}`);
      else if (!fs.existsSync(it.workdir)) {
        if (createDirs) it.mkdir = true;
        else warnings.push(`${tag}: 작업 폴더가 없음: ${it.workdir}`);
      }
      it.match = [];
      for (const m of match) {
        const s = oneLine(m);
        if (!s) { errors.push(`${tag}: match에 빈 줄이 있어요`); continue; }
        if (s.length > 200) { errors.push(`${tag}: match 한 줄은 200자까지`); continue; }
        if (/^[A-Za-z]:\\/.test(s)) { const w = dirProblem(s, { pick: true, home, allowUnder }); if (w) errors.push(`${tag}: match ${s} — ${w}`); }
        it.match.push(s);
      }
      it.units = [];
      const useen = new Set();
      for (const u of units) {
        const un = String(u?.name ?? '').trim();
        if (!un || NAME_BAD.test(un) || /[. ]$/.test(un)) { errors.push(`${tag}: 하위 항목 이름 "${un}"을 쓸 수 없어요`); continue; }
        if (useen.has(un)) { errors.push(`${tag}: 하위 항목 "${un}"이 둘이에요`); continue; }
        useen.add(un);
        it.units.push({ name: un, summary: oneLine(u.summary).slice(0, 200) });
      }
      it.preset = d.preset ? String(d.preset) : null;
      it.example = it.preset ? (presetDepts[it.preset]?.example ?? null) : null;
      it.body = d.body != null ? `${String(d.body).replace(/\r\n/g, '\n').trim()}\n` : composeRole(name, d.role ?? {});
      it.bad = errors.length > errBefore;   // 칸에 오류가 있는 부서는 글을 만들지 않는다
    }
    // 겹치는 경로 match·workdir (경고만)
    const owners = new Map();
    for (const it of items) {
      const paths = it.keep ? [it.cur.workdir, ...(it.cur.match ?? [])] : [it.workdir, ...(it.match ?? [])];
      for (const p of paths.filter((x) => typeof x === 'string' && /^[A-Za-z]:\\/.test(x))) {
        const k = p.toLowerCase();
        if (!owners.has(k)) owners.set(k, new Set());
        owners.get(k).add(it.name);
      }
    }
    for (const it of items.filter((x) => !x.keep)) {
      for (const m of it.match ?? []) {
        const o = owners.get(m.toLowerCase());
        if (o && o.size > 1) warnings.push(`${it.name}: match ${m}이 다른 부서(${[...o].filter((x) => x !== it.name).join('·')})와 겹쳐요`);
      }
    }
    const trash = [];
    for (const r of remove) {
      const p = PROTECTED[r];
      if (!existing.has(r)) { errors.push(`${r}: 없는 부서라 지울 수 없어요`); continue; }
      if (p?.level === 'lock') { errors.push(`${r}: ${p.why}`); continue; }
      if (p?.level === 'warn') { confirms.push({ dept: r, why: p.why }); warnings.push(`${r}: ${p.why}`); }
      const n = recordsOf(r);
      if (n) { errors.push(`${r}: 이 부서 앞으로 기록 ${n}건이 있어 지울 수 없어요`); continue; }
      trash.push({ dept: r, rel: `부서/${r}` });
    }

    // 2. 순서: 고정 번호, 나머지는 차례로 2, 3, 4 …  (입력에 없는 기존 부서는 뒤에 그대로 이어 붙인다)
    const rest = [...existing.values()].filter((d) => !seen.has(d.name) && !remove.includes(d.name))
      .map((d) => ({ name: d.name, cur: d, keep: true, src: {} }));
    const all = [...items, ...rest];
    let next = 2;
    for (const it of all) {
      if (FIXED_ORDER[it.name] != null) it.order = FIXED_ORDER[it.name];
      else { it.order = next++; if (it.order > 89) errors.push(`${it.name}: 부서가 너무 많아요 (번호 89까지)`); }
    }

    // 3. 파일 (글로만)
    const pending = new Map();   // rel → 새 글
    const created = new Set();
    const notes = new Map();
    const copies = [];
    const disk = (rel) => (pending.has(rel) ? pending.get(rel) : readText(vaultAbs(rel)));
    const put = (rel, text, note = null) => {
      const before = readText(vaultAbs(rel));
      if (before === text) { pending.delete(rel); return; }
      pending.set(rel, text);
      if (before == null) created.add(rel);
      if (note) notes.set(rel, note);
    };
    const fm = (data) => `---\n${stringifyYaml(data, { lineWidth: 0 })}---\n`;
    const fillPh = (t) => t.replaceAll('{{BRAIN}}', brainDir).replaceAll('{{WORK}}', workRoot).replaceAll('{{HOME}}', home);
    for (const it of all) {
      const rel = `부서/${it.name}/규칙.md`;
      if (it.keep) {
        const before = readText(vaultAbs(rel));
        const orderSame = (it.cur.order ?? null) === it.order;
        const engineSame = (it.cur.engine ?? null) === (it.engine ?? null);
        if (before == null || (orderSame && engineSame)) continue;
        const f = splitFrontmatter(before);
        if (!f) continue;
        let y = f.yaml;
        if (!orderSame) y = /^order:.*$/m.test(y) ? y.replace(/^order:.*$/m, `order: ${it.order}`) : y.replace(/^(name:.*)$/m, `$1\norder: ${it.order}`);
        if (!engineSame) {
          if (it.engine == null) y = y.replace(/^engine:.*\r?\n?/m, '');
          else y = /^engine:.*$/m.test(y) ? y.replace(/^engine:.*$/m, `engine: ${it.engine}`) : y.replace(/^(name:.*)$/m, `$1\nengine: ${it.engine}`);
        }
        const notes = [!orderSame ? `순서 ${it.cur.order ?? '없음'} → ${it.order}` : null, !engineSame ? `엔진 ${it.cur.engine ?? '기본'} → ${it.engine ?? '기본'}` : null].filter(Boolean).join(' · ');
        put(rel, before.replace(f.yaml, y), notes);
        continue;
      }
      if (it.bad || !it.name || NAME_BAD.test(it.name)) continue;
      const exDir = it.example ? path.join(exampleDir, '부서', it.example) : null;
      if (exDir && it.example === it.name && !it.cur && fs.existsSync(exDir)) {
        // 예시 부서를 옮긴다: <회사 이름>을 회사 폴더 이름으로, 규칙.md의 order·color·model·workdir는 입력 값으로
        if (!company || NAME_BAD.test(company) || /[. ]$/.test(company) || company.length > 60) { errors.push(`${it.name}: 회사 폴더 이름이 비었거나 쓸 수 없는 글자가 있어요`); continue; }
        const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : e.name.endsWith('.md') ? [path.join(dir, e.name)] : []));
        for (const f of walk(exDir)) {
          const sub = posix(path.relative(exDir, f));
          const r = `부서/${it.name}/${sub}`;
          let t = fillPh(fs.readFileSync(f, 'utf8')).replaceAll('<회사 이름>', company);
          if (sub === '규칙.md') {
            const s = splitFrontmatter(t);
            const data = { ...(s ? parseYaml(s.yaml) ?? {} : {}), type: '부서', name: it.name, order: it.order, workdir: it.workdir, color: it.color };
            if (it.model) data.model = it.model; else delete data.model;
            if (it.engine) data.engine = it.engine; else delete data.engine;
            if (it.summary) data.summary = it.summary;
            const ord = { type: data.type, name: data.name, order: data.order, summary: data.summary, workdir: data.workdir, color: data.color, model: data.model, engine: data.engine, match: data.match };
            for (const k of Object.keys(ord)) if (ord[k] === undefined) delete ord[k];
            t = fm({ ...ord, ...data }) + (s ? s.body : t);
          } else if (fs.existsSync(vaultAbs(r))) continue;   // 이미 있는 하위·공정 문서는 건드리지 않는다
          put(r, t);
        }
        const exWork = path.join(exampleDir, '부서작업', it.example, '회사 이름');
        if (fs.existsSync(exWork)) {
          const walkAll = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walkAll(path.join(dir, e.name)) : [path.join(dir, e.name)]));
          for (const f of walkAll(exWork)) {
            const to = posix(path.join('부서작업', it.name, company, path.relative(exWork, f)));
            if (fs.existsSync(path.join(brainDir, to))) continue;
            copies.push({ from: posix(path.relative(brainDir, f)), to });
          }
        }
        continue;
      }
      const data = { type: '부서', name: it.name, order: it.order, ...(it.summary ? { summary: it.summary } : {}), workdir: it.workdir, color: it.color, ...(it.model ? { model: it.model } : {}), ...(it.engine ? { engine: it.engine } : {}), ...(it.match.length ? { match: it.match } : {}) };
      put(rel, fm(data) + it.body);
      it.units.forEach((u, k) => {
        const ur = `부서/${it.name}/하위/${u.name}.md`;
        if (fs.existsSync(vaultAbs(ur))) return;   // 이미 있는 하위 문서는 그대로
        put(ur, fm({ type: '하위', name: u.name, dept: it.name, order: k + 1, ...(u.summary ? { summary: u.summary } : {}) }) + `# ${u.name}\n\n${u.summary}\n`);
      });
    }
    const final = all.map((it) => ({
      name: it.name, order: it.order,
      route: it.keep ? oneLine(it.src.route ?? '') : it.route,
      summary: it.keep ? oneLine(it.cur.summary ?? '') : it.summary,
    })).filter((d) => d.name);
    // 비서실 표 · 관제실 목록
    const routeRel = '부서/비서실/규칙.md';
    const rt = disk(routeRel);
    if (rt != null) {
      const r = rewriteRouting(rt, final);
      if (r.warning) warnings.push(`${routeRel}: ${r.warning}`);
      const before = readText(vaultAbs(routeRel)) ?? '';
      const dl = diffLines(before, r.text, 0);
      put(routeRel, r.text, `'부서 고르는 기준' 표: +${dl.filter((x) => x.op === '+').length}줄 −${dl.filter((x) => x.op === '-').length}줄`);
    } else warnings.push(`${routeRel}가 없어 부서 고르는 표를 고치지 못해요`);
    const rosterRel = '비서실장.md';
    const ro = disk(rosterRel);
    if (ro != null) {
      const t = rewriteRoster(ro, final);
      const dl = diffLines(readText(vaultAbs(rosterRel)) ?? '', t, 0);
      put(rosterRel, t, `'거느리는 부서' 목록: +${dl.filter((x) => x.op === '+').length}줄 −${dl.filter((x) => x.op === '-').length}줄`);
    }

    // 4. 가상 형식 검사: 지금 파일에서 지울 것을 빼고 새 글을 끼운다
    const gone = (rel) => trash.some((t) => rel.startsWith(`${t.rel}/`));
    const nowFiles = store.files();
    const base = checkVault({ root, files: nowFiles });
    const baseErr = new Set(base.errors);
    const files = nowFiles.filter((f) => !gone(f.rel) && !pending.has(f.rel));
    for (const [rel, text] of pending) files.push(parseVaultFile(vaultAbs(rel), rel, text));
    const vc = checkVault({ root, files });
    const touched = (e) => [...pending.keys()].some((rel) => e.startsWith(`${rel}:`));
    for (const e of vc.errors) if (!baseErr.has(e) || touched(e)) errors.push(e);
    const mkdirs = [...new Set(all.filter((it) => it.mkdir).map((it) => it.workdir))];
    for (const w of vc.warnings) {
      if (!touched(w)) continue;
      if (mkdirs.some((d) => w.endsWith(`작업 폴더가 없음: ${d}`))) continue;
      warnings.push(w);
    }

    // 5. 지문
    const trashFiles = trash.flatMap((t) => {
      const dir = vaultAbs(t.rel);
      const walk = (d) => (fs.existsSync(d) ? fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)])) : []);
      return walk(dir).map((f) => posix(path.relative(root, f)));
    });
    const hashRels = [...new Set([...pending.keys(), ...trashFiles])].sort();
    const hash = sha1(hashRels.map((rel) => `${rel}\n${readText(vaultAbs(rel)) ?? '∅'}`).join('\n\u0001'));

    return { errors, warnings, confirms, pending, created, notes, trash, trashFiles, mkdirs, copies, hash };
  }

  function planDepts(input) {
    const p = buildPlan(input);
    const create = [], update = [];
    for (const [rel, text] of p.pending) {
      if (p.created.has(rel)) create.push({ rel, text });
      else {
        const lines = diffLines(readText(vaultAbs(rel)) ?? '', text);
        update.push({ rel, lines, note: p.notes.get(rel) ?? `+${lines.filter((x) => x.op === '+').length}줄 −${lines.filter((x) => x.op === '-').length}줄` });
      }
    }
    return {
      ok: p.errors.length === 0, hash: p.hash, create, update, trash: p.trash, mkdirs: p.mkdirs, copies: p.copies,
      errors: p.errors, warnings: [...new Set(p.warnings)], confirms: p.confirms,
    };
  }

  // 휴지통으로 보내도 되는 곳인지 다시 본다: 부서 폴더 안, 또는 이번 저장이 만든 것
  function trashChecked(p, allowed = new Set()) {
    const abs = path.resolve(p);
    const deptRoot = path.join(root, '부서') + path.sep;
    if (!(abs.startsWith(deptRoot) && abs.length > deptRoot.length) && !allowed.has(abs)) throw new StoreError(`휴지통으로 보낼 수 없는 경로: ${abs}`, 500);
    return toTrash(abs);
  }

  function uniqueStamp() {
    const s = backupStamp(now());
    let id = s, k = 2;
    while (fs.existsSync(path.join(backupRoot, id))) id = `${s}-${k++}`;
    return id;
  }

  async function applyDepts(input, { hash, confirmed = [] } = {}) {
    return store.batch(async () => {
      const p = buildPlan(input);
      if (p.errors.length) throw Object.assign(new StoreError(p.errors.join('\n'), 400), { errors: p.errors });
      if (p.hash !== hash) throw new StoreError('그 사이 문서가 바뀌었어요 — 계획을 다시 확인하세요', 409);
      const ok = new Set((confirmed ?? []).map(String));
      const missing = p.confirms.filter((c) => !ok.has(c.dept));
      if (missing.length) throw new StoreError(`확인이 필요한 부서: ${missing.map((c) => c.dept).join('·')}`, 400);

      // 1. 사본
      const id = uniqueStamp();
      const bdir = path.join(backupRoot, id);
      const created = [...p.created], updated = [...p.pending.keys()].filter((r) => !p.created.has(r));
      const createdDirs = [...new Set(created.map((r) => r.split('/').slice(0, 2).join('/')))].filter((d) => !fs.existsSync(vaultAbs(d)));
      fs.mkdirSync(bdir, { recursive: true });
      for (const rel of [...updated, ...p.trashFiles]) fs.copyFileSync(vaultAbs(rel), (fs.mkdirSync(path.dirname(path.join(bdir, 'vault', rel)), { recursive: true }), path.join(bdir, 'vault', rel)));
      const mkdirs = p.mkdirs.filter((d) => !fs.existsSync(d));
      const manifest = { at: stamp(now()), created, createdDirs, updated, trashed: p.trash.map((t) => t.rel), trashFiles: p.trashFiles, mkdirs, copies: [], undone: false };
      const saveManifest = () => writeAtomic(path.join(bdir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
      saveManifest();

      // 2. 폴더
      for (const d of mkdirs) fs.mkdirSync(d, { recursive: true });
      // 3. 문서 (실패하면 쓴 것을 되돌린다)
      const done = [];
      const rollback = async () => {
        for (const rel of done.filter((r) => !p.created.has(r))) writeAtomic(vaultAbs(rel), fs.readFileSync(path.join(bdir, 'vault', rel), 'utf8'));
        const allowed = new Set([...createdDirs, ...created].map((r) => path.resolve(vaultAbs(r))));
        for (const d of createdDirs) if (fs.existsSync(vaultAbs(d))) await trashChecked(vaultAbs(d), allowed).catch(() => {});
        for (const rel of done.filter((r) => p.created.has(r) && !createdDirs.some((d) => r.startsWith(`${d}/`)))) await trashChecked(vaultAbs(rel), allowed).catch(() => {});
        store.invalidate();
      };
      try {
        for (const [rel, text] of p.pending) { writeAtomic(vaultAbs(rel), text); done.push(rel); }
      } catch (e) {
        await rollback();
        throw new StoreError(`저장하다 실패해 되돌렸어요 — ${e.message}`, 500);
      }
      // 4. 예시 복사 (받는 쪽에 있으면 건너뜀)
      for (const c of p.copies) {
        const to = path.join(brainDir, ...c.to.split('/'));
        if (fs.existsSync(to)) continue;
        fs.mkdirSync(path.dirname(to), { recursive: true });
        fs.copyFileSync(path.resolve(brainDir, c.from), to);
        manifest.copies.push(c.to);
      }
      saveManifest();
      // 5. 휴지통
      for (const t of p.trash) await trashChecked(vaultAbs(t.rel));
      store.invalidate();
      // 진짜 형식 검사 (안전그물)
      const check = checkVault(loadVault(root));
      const bad = check.errors.filter((e) => done.some((rel) => e.startsWith(`${rel}:`)));
      if (bad.length && !p.trash.length) {
        await rollback();
        manifest.undone = true;
        saveManifest();
        throw new StoreError(`형식 검사에 걸려 되돌렸어요 — ${bad.slice(0, 5).join(' / ')}`, 500);
      }
      updateState((s) => { s.done.depts = true; s.lastApply = id; });
      return { ok: true, id, depts: created.filter((r) => /^부서\/[^/]+\/규칙\.md$/.test(r)).length, created: created.length, updated: updated.length, trashed: p.trash.length, changed: [...p.pending.keys()], check: { errors: check.errors.length, warnings: check.warnings.length } };
    });
  }

  async function undoLast() {
    const ids = fs.existsSync(backupRoot)
      ? fs.readdirSync(backupRoot).filter((n) => fs.existsSync(path.join(backupRoot, n, 'manifest.json'))).sort()
      : [];
    if (!ids.length) return { ok: false, reason: '되돌릴 저장이 없어요' };
    const id = ids.at(-1);
    const bdir = path.join(backupRoot, id);
    const mf = path.join(bdir, 'manifest.json');
    const m = JSON.parse(fs.readFileSync(mf, 'utf8'));
    if (m.undone) return { ok: false, reason: '가장 최근 저장은 이미 되돌렸어요' };
    if (m.trashed?.length) return { ok: false, reason: '휴지통으로 보낸 부서가 있어 자동으로 되돌릴 수 없어요 — 휴지통에서 직접 되살린 뒤 부서 단계를 다시 저장하세요' };
    return store.batch(async () => {
      for (const rel of m.updated ?? []) writeAtomic(vaultAbs(rel), fs.readFileSync(path.join(bdir, 'vault', rel), 'utf8'));
      const allowed = new Set([
        ...(m.createdDirs ?? []).map((r) => path.resolve(vaultAbs(r))),
        ...(m.created ?? []).map((r) => path.resolve(vaultAbs(r))),
        ...(m.copies ?? []).map((r) => path.resolve(brainDir, r)),
        ...(m.mkdirs ?? []).map((d) => path.resolve(d)),
      ]);
      for (const d of m.createdDirs ?? []) if (fs.existsSync(vaultAbs(d))) await trashChecked(vaultAbs(d), allowed);
      for (const rel of m.created ?? []) {
        if ((m.createdDirs ?? []).some((d) => rel.startsWith(`${d}/`))) continue;
        if (fs.existsSync(vaultAbs(rel))) await trashChecked(vaultAbs(rel), allowed);
      }
      for (const r of m.copies ?? []) { const p = path.resolve(brainDir, r); if (fs.existsSync(p)) await trashChecked(p, allowed); }
      for (const d of [...(m.mkdirs ?? [])].reverse()) {
        try { if (fs.readdirSync(d).length === 0) await trashChecked(d, allowed); } catch { /* 없음 */ }
      }
      store.invalidate();
      m.undone = true;
      writeAtomic(mf, `${JSON.stringify(m, null, 2)}\n`);
      return { ok: true, id, changed: [...(m.updated ?? []), ...(m.created ?? [])] };
    });
  }

  // ── 폴더 고르기 ──
  function drives() {
    if (process.platform !== 'win32') return [{ name: '/', path: '/' }];
    const out = [];
    for (let c = 67; c <= 90; c++) { const p = `${String.fromCharCode(c)}:\\`; if (fs.existsSync(p)) out.push({ name: `${String.fromCharCode(c)}:`, path: p }); }
    return out;
  }
  function dirs(p) {
    const q = String(p ?? '').trim();
    if (!q) return { path: '', parent: null, dirs: [], drives: drives() };
    safeDir(q, { home, mustExist: true });
    const parent = path.dirname(q) === q ? '' : path.dirname(q);
    let ents;
    try { ents = fs.readdirSync(q, { withFileTypes: true }); } catch { return { path: q, parent, dirs: [], hint: '열 수 없는 폴더예요' }; }
    const list = ents.filter((e) => e.isDirectory() && !/^[.$]/.test(e.name) && e.name !== 'System Volume Information')
      .map((e) => e.name).sort((a, b) => a.localeCompare(b, 'ko', { numeric: true })).slice(0, 300)
      .map((name) => ({ name, path: path.join(q, name) }));
    return { path: q, parent, dirs: list, pickable: dirProblem(q, { pick: true, home, allowUnder }) == null };
  }
  function makeDir(parent, name) {
    safeDir(String(parent ?? ''), { pick: true, home, mustExist: true, allowUnder });
    const n = String(name ?? '').trim();
    if (!n || NAME_BAD.test(n) || /[<>:"|?*]/.test(n) || /[. ]$/.test(n) || n.length > 60) throw new StoreError('폴더 이름이 비었거나 쓸 수 없는 글자가 있어요 (60자까지)');
    const p = path.join(parent, n);
    try { fs.mkdirSync(p); } catch (e) { if (e.code === 'EEXIST') throw new StoreError('이미 있는 폴더예요', 409); throw new StoreError(`폴더를 만들지 못함: ${e.message}`, 500); }
    return { path: p };
  }

  return {
    status, readState, patchState, dismiss, complete, setModel, setHooksBySetup, setEngine, setEngineModel, setAccess, markVerified, markNoticed, preflight, presets, listDepts,
    planChief, applyChief, planDepts, applyDepts, undoLast, dirs, makeDir, workdirOf, resolveWorkdir,
    changeWorkRoot: (oldRoot, newRoot) => {
      let n = 0;
      for (const f of [vaultAbs('CLAUDE.md'), path.join(brainDir, '부서작업', 'README.md')]) {
        const t = readText(f);
        if (t == null) continue;
        const u = swapRoot(t, brainDir, oldRoot, newRoot);
        if (u !== t) { writeAtomic(f, u); n++; }
      }
      return n;
    },
  };
}
