// 시냅스: 보관함 밖의 참고 문서(md)와 그 폴더를 그래프에 붙인다.
//   부서 작업 폴더(workdir)를 훑어 md 파일과 md가 든 폴더를 점으로 만든다(읽기 전용).
//   트리  = 폴더 → 하위 폴더 → 문서. md 없이 한 갈래로만 이어지는 폴더는 이름을 합쳐 한 점으로 줄인다.
//   시냅스 = 문서가 적은 경로·md 링크·[[링크]]를 그 점으로 잇는다(절대·상대·끝부분 경로 모두).
// 폴더를 훑은 결과는 TTL 동안 재사용한다(화면이 1분 안에 바뀐 파일을 볼 필요는 없다).
// 서버가 멈추지 않게: synapse()는 절대 훑지 않는다. 결과가 없거나 오래됐으면 지금 가진 것(처음엔 빈 결과)으로 답하고,
//   뒤에서 한 번에 한 루트씩 비동기로 훑는다(fs.promises + 8ms마다 양보). 끝나면 onScan 알림 → 화면이 지도를 다시 받는다.
// 겹치는 루트(바깥 폴더가 다른 루트를 품음): 바깥 루트는 안쪽 루트 폴더로 내려가지 않는다 — 폴더는 한 번만 읽고,
//   문서는 가장 좁은 루트의 부서에 속한다. 바깥 문서가 안쪽 문서를 가리키는 링크는 전체 resolve로 따로 잇는다.
import fs from 'node:fs';
import path from 'node:path';

const SKIP = /^(node_modules|\.git|\.github|venv.*|\.venv|__pycache__|_삭제대기|dist|site-packages|\.cache|third_party)$/i;
// 저장소 관리용 문서는 지식이 아니다
const SKIP_FILE = /^(code_of_conduct|contributing|license|security|pull_request_template|issue_template)(\.\w+)?\.md$/i;
const MAX_FILES = 4000;
const MAX_READ = 300_000;
const HEAD_BYTES = 900_000;          // 앞 30만 자를 얻는 데 충분한 바이트 (UTF-8은 글자당 3바이트 이하)
const TTL = 5 * 60_000;   // 지나면 다음 요청은 옛 결과를 주고, 뒤에서 다시 훑는다
const SLOW_TTL = 30 * 60_000;        // 3초 넘게 걸린 큰 루트는 30분에 한 번만
const SLICE_MS = 8;
const GENERIC = /^(skill|index|claude|agents|changelog|notes)$/i;

export const norm = (p) => String(p).replace(/\\/g, '/').replace(/\/+$/, '');
export const keyOf = (p) => norm(p).toLowerCase();
const dirOf = (abs) => abs.slice(0, abs.lastIndexOf('/'));
const baseOf = (abs) => abs.slice(abs.lastIndexOf('/') + 1);
export const isExtId = (id) => typeof id === 'string' && (id.startsWith('ext:') || id.startsWith('dir:'));

// 문서에서 경로 후보 뽑기: `코드`, [글](경로), 맨 경로.md, [[이름]]
const CANDIDATES = [
  /`([^`\n]{3,240})`/g,
  /\]\(([^)\s]+)\)/g,
  /(?:^|[\s(])((?:[A-Za-z]:)?[^\s`'"()<>|[\]]*\.md)\b/gim,
  /\[\[([^\]|#]+)/g,
];
export function candidates(text) {
  const out = new Set();
  for (const re of CANDIDATES) for (const m of text.matchAll(re)) out.add(m[1]);
  return [...out];
}

// 일정 시간마다 이벤트 루프에 양보한다
function breather() {
  let last = Date.now();
  return async () => { if (Date.now() - last > SLICE_MS) { await new Promise((r) => setImmediate(r)); last = Date.now(); } };
}

// skip: 내려가지 않을 폴더(소문자 키) — 다른 루트가 맡은 안쪽 폴더
async function crawl(root, skip, breath) {
  const files = [];
  const dirs = new Map();
  async function walk(d, depth) {
    if (depth > 14 || files.length >= MAX_FILES) return false;
    if (depth > 0 && skip.has(keyOf(d))) return false;
    let ents;
    try { ents = await fs.promises.readdir(d, { withFileTypes: true }); } catch { return false; }
    await breath();
    const me = { abs: norm(d), files: [], subdirs: [] };
    // git으로 받아 온 남의 저장소는 README 하나로만 (엔진 하나 = 점 하나)
    const cloned = depth > 0 && ents.some((e) => e.name === '.git');
    for (const e of ents) {
      const abs = norm(path.join(d, e.name));
      if (e.isDirectory()) { if (!cloned && !SKIP.test(e.name) && await walk(abs, depth + 1)) me.subdirs.push(abs); }
      else if (e.isFile() && /\.md$/i.test(e.name) && !SKIP_FILE.test(e.name) && (!cloned || /^readme\.md$/i.test(e.name)) && files.length < MAX_FILES) { me.files.push(abs); files.push(abs); }
    }
    me.subdirs.sort(); me.files.sort();
    const keep = me.files.length > 0 || me.subdirs.length > 0;
    if (keep) dirs.set(keyOf(d), me);
    return keep;
  }
  await walk(root, 0);
  // 점에 붙일 크기·시각: 폴더(README 또는 폴더 자체)와 md 파일의 stat을 8개씩 미리 받아 둔다
  const want = [];
  for (const d of dirs.values()) { want.push(d.files.find((f) => /^readme\.md$/i.test(baseOf(f))) ?? d.abs); want.push(...d.files); }
  const stats = new Map();
  for (let i = 0; i < want.length; i += 8) {
    const part = want.slice(i, i + 8);
    const got = await Promise.all(part.map((p) => fs.promises.stat(p).catch(() => null)));
    part.forEach((p, j) => stats.set(p, got[j]));
    await breath();
  }
  return { dirs, files, stats };
}

// 파일 앞부분만 읽는다
async function readHead(file) {
  const fh = await fs.promises.open(file, 'r');
  try {
    const buf = Buffer.alloc(HEAD_BYTES);
    const { bytesRead } = await fh.read(buf, 0, HEAD_BYTES, 0);
    return buf.toString('utf8', 0, bytesRead).slice(0, MAX_READ);
  } finally { await fh.close(); }
}

const stamp = (ms) => new Date(ms - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16);
const under = (k, set) => { for (const s of set) if (k === s || k.startsWith(`${s}/`)) return true; return false; };

// 루트 폴더 하나 → 점·트리·서로 간 링크 (비동기, 조각마다 양보)
export async function scanRoot(root, dept, skip = new Set()) {
  root = norm(root);
  const breath = breather();
  const { dirs, stats } = await crawl(root, skip, breath);
  const statOf = (p) => stats.get(p) ?? null;
  const nodes = new Map();          // id → node
  const byPath = new Map();         // 경로(소문자) → id
  const bySeg = new Map();          // 마지막 이름(소문자) → [경로]
  const children = new Map();       // id → [id] (폴더 안)
  const index = (abs, id) => {
    const k = keyOf(abs);
    byPath.set(k, id);
    const seg = k.slice(k.lastIndexOf('/') + 1);
    (bySeg.get(seg) ?? bySeg.set(seg, []).get(seg)).push(k);
  };
  const addChild = (p, c) => { if (p) (children.get(p) ?? children.set(p, []).get(p)).push(c); };

  function addDir(abs, parent, prefix, aliases) {
    const d = dirs.get(keyOf(abs));
    const name = prefix ? `${prefix}/${baseOf(abs)}` : baseOf(abs);
    // md 없이 한 갈래로만 이어지는 폴더는 아래 폴더와 합친다 ("2. Tools/렌더엔진")
    if (abs !== root && d.files.length === 0 && d.subdirs.length === 1) return addDir(d.subdirs[0], parent, name, [...aliases, abs]);
    const id = `dir:${abs}`;
    const readme = d.files.find((f) => /^readme\.md$/i.test(baseOf(f))) ?? null;
    const st = statOf(readme ?? abs);
    nodes.set(id, { id, type: '폴더', title: name, dept, abs, readme, parent, bytes: st && readme ? st.size : 0, created: st ? stamp(st.birthtimeMs || st.mtimeMs) : null, time: st ? stamp(st.mtimeMs) : null });
    addChild(parent, id);
    index(abs, id);
    for (const a of aliases) index(a, id);
    if (readme) index(readme, id);
    for (const f of d.files) {
      if (f === readme) continue;
      const fid = `ext:${f}`;
      const stem = baseOf(f).replace(/\.md$/i, '');
      const fs1 = statOf(f);
      nodes.set(fid, { id: fid, type: '참고', title: GENERIC.test(stem) ? `${baseOf(abs)}/${stem}` : stem, dept, abs: f, parent: id, bytes: fs1?.size ?? 0, created: fs1 ? stamp(fs1.birthtimeMs || fs1.mtimeMs) : null, time: fs1 ? stamp(fs1.mtimeMs) : null });
      addChild(id, fid);
      index(f, fid);
    }
    for (const s of d.subdirs) addDir(s, id, '', []);
    return id;
  }
  const rootId = dirs.has(keyOf(root)) ? addDir(root, null, '', []) : null;

  // 탐색 하나 안에서는 같은 경로의 존재 확인을 다시 하지 않는다 (탐색이 끝난 뒤의 요청은 그때그때 본다)
  let exists = new Map();
  const existsOnce = (abs) => {
    if (!exists) return fs.existsSync(abs);
    let v = exists.get(abs);
    if (v === undefined) { v = fs.existsSync(abs); exists.set(abs, v); }
    return v;
  };
  // 경로 글자 하나 → 점 id (못 찾으면 null). exact면 실제로 있는 파일의 가까운 폴더로 돌려 대지 않는다
  function resolve(raw, fromDir, exact = false) {
    let p = String(raw).trim().replace(/^["'`]+|["'`,;:)]+$/g, '');
    p = norm(p.split(/[<*?|>]/)[0].trim());
    if (p.length < 3 || /^https?:/i.test(p) || /\s-{1,2}\w/.test(p)) return null;
    try { p = decodeURIComponent(p); } catch { /* 그대로 */ }
    const near = (abs) => {           // 있는 파일이면 가장 가까운 점(폴더)으로 — 다른 루트가 맡은 폴더 안이면 그 루트에 맡긴다
      if (exact || !keyOf(abs).startsWith(`${keyOf(root)}/`) || under(keyOf(abs), skip) || !existsOnce(abs)) return null;
      for (let a = abs; a.length > root.length; a = dirOf(a)) { const hit = byPath.get(keyOf(a)); if (hit) return hit === rootId ? null : hit; }
      return null;
    };
    if (/^[a-z]:\//i.test(p)) return byPath.get(keyOf(p)) ?? (p.includes('/') ? near(p) : null);
    for (const base of [fromDir, root]) {
      if (!base) continue;
      const abs = path.posix.normalize(`${base}/${p}`);
      const hit = byPath.get(keyOf(abs));
      if (hit) return hit;
    }
    // 끝부분이 맞는 경로가 하나뿐이면 그것 ("상시/공통/도구_기능대장.md", "gf-shorts-guide.md")
    const k = keyOf(p).replace(/^\.\//, '');
    const seg = k.slice(k.lastIndexOf('/') + 1);
    if (!seg.includes('.') && !k.includes('/')) return null;   // 맨 낱말은 링크로 치지 않는다
    const list = (bySeg.get(seg) ?? bySeg.get(`${seg}.md`) ?? []).filter((x) => x === k || x.endsWith(`/${k}`) || x.endsWith(`/${k}.md`));
    if (list.length === 1) return byPath.get(list[0]);
    if (k.includes('/')) return near(path.posix.normalize(`${root}/${p}`));
    return null;
  }

  // 참고 문서끼리의 시냅스. 다른 루트가 맡은 폴더를 가리키는 후보는 cross로 모아 두었다가 전체 resolve로 잇는다
  const links = [];
  const cross = [];
  for (const n of nodes.values()) {
    const file = n.type === '참고' ? n.abs : n.readme;
    if (!file) continue;
    let text = '';
    try { text = await readHead(file); } catch { continue; }
    await breath();
    const from = dirOf(file);
    for (const c of candidates(text)) {
      const t = resolve(c, from);
      if (t && t !== n.id) links.push([n.id, t]);
      else if (!t && skip.size) {
        // resolve와 같은 두 기준(문서 폴더·루트)으로 본다
        const p = norm(String(c).trim().replace(/^["'`]+|["'`,;:)]+$/g, ''));
        const bases = /^[a-z]:\//i.test(p) ? [p] : [path.posix.normalize(`${from}/${p}`), path.posix.normalize(`${root}/${p}`)];
        const abs = bases.find((b) => under(keyOf(b), skip));
        if (abs) cross.push([n.id, abs]);
      }
      await breath();
    }
  }
  exists = null;
  return { root, dept, rootId, nodes, children, links, cross, resolve };
}

const empty = (root, dept) => ({ root: norm(root), dept, rootId: null, nodes: new Map(), children: new Map(), links: [], cross: [], resolve: () => null });

const scans = new Map();   // 루트 키 → { at, ttl, sig, data }
const waiting = new Map(); // 루트 키 → { root, dept, skip, sig } (뒤에서 훑을 차례)
const listeners = new Set();
let generation = 0;
let running = null;        // 지금 도는 뒤 탐색 (한 번에 하나)
let runningJob = null;     // 그 탐색의 { k, sig } — 도는 동안 같은 일을 다시 줄 세우지 않게

// 탐색이 끝날 때마다 부른다 (서버는 화면에 지도를 다시 받으라고 알린다)
export function onScan(fn) { listeners.add(fn); return () => listeners.delete(fn); }

function pump() {
  if (running || !waiting.size) return;
  const [k, job] = waiting.entries().next().value;
  waiting.delete(k);
  runningJob = { k, sig: job.sig };
  const t0 = Date.now();
  running = scanRoot(job.root, job.dept, job.skip)
    .then((data) => {
      const took = Date.now() - t0;
      scans.set(k, { at: Date.now(), ttl: took > 3000 ? SLOW_TTL : TTL, sig: job.sig, data });
      generation += 1;
      for (const fn of listeners) { try { fn({ root: job.root, ms: took }); } catch { /* 알림 실패는 무시 */ } }
    })
    .catch((e) => {
      console.error('참고 폴더 탐색 실패', job.root, e.message);
      const old = scans.get(k);
      if (old) old.at = Date.now(); else scans.set(k, { at: Date.now(), ttl: TTL, sig: job.sig, data: empty(job.root, job.dept) });
    })
    .finally(() => { running = null; runningJob = null; pump(); });
}

// 뒤 탐색이 모두 끝날 때 풀린다 (테스트용)
export async function idle() {
  while (running || waiting.size) { pump(); await running; }
}

// roots: [{ root, dept, skip? }] — 같은 폴더를 두 부서가 쓰면 앞의 부서. 이 함수는 훑지 않는다(뒤에 맡긴다)
export function synapse(roots) {
  const seen = new Set();
  const uniq = [];
  for (const r of roots) { const k = keyOf(r.root); if (!seen.has(k)) { seen.add(k); uniq.push({ ...r, k }); } }
  const list = [];
  for (const r of uniq) {
    // 나보다 안쪽에 있는 다른 루트 + 따로 받은 skip(보관함 등)은 내려가지 않는다
    const skip = new Set([...uniq.filter((o) => o.k !== r.k && o.k.startsWith(`${r.k}/`)).map((o) => o.k), ...(r.skip ?? []).map(keyOf)]);
    const sig = `${r.dept}|${[...skip].sort().join('|')}`;
    const hit = scans.get(r.k);
    const stale = !hit || hit.sig !== sig || Date.now() - hit.at > hit.ttl;
    const busy = runningJob?.k === r.k && runningJob.sig === sig;
    // 기다리는 일이 옛 설정이면 지금 설정으로 바꿔 끼운다 (폐기된 설정의 탐색이 나중에 결과를 덮지 않게)
    // 줄에 선 일이 지금 설정과 다르면 치운다 (캐시가 이미 지금 설정이거나, 지금 도는 탐색이 이 설정일 때도)
    if (waiting.get(r.k)?.sig !== undefined && waiting.get(r.k).sig !== sig) waiting.delete(r.k);
    if (stale && !busy && !waiting.has(r.k)) waiting.set(r.k, { root: r.root, dept: r.dept, skip, sig });
    list.push(hit?.data ?? empty(r.root, r.dept));
  }
  pump();
  const node = (id) => { for (const s of list) { const n = s.nodes.get(id); if (n) return n; } return null; };
  const resolve = (raw, fromDir = null, exact = false) => { for (const s of list) { const t = s.resolve(raw, fromDir, exact); if (t) return t; } return null; };
  // 루트를 건너는 링크 (바깥 문서 → 안쪽 루트 문서)
  const scansOut = list.map((s) => {
    if (!s.cross?.length) return s;
    const extra = [];
    for (const [from, abs] of s.cross) { const t = resolve(abs, null, true); if (t && t !== from) extra.push([from, t]); }
    return extra.length ? { ...s, links: [...s.links, ...extra] } : s;
  });
  return {
    gen: generation,
    scans: scansOut,
    node,
    // 보관함 문서처럼 어느 루트에도 속하지 않은 글에서 경로를 찾는다
    resolve,
    children: (id) => { for (const s of list) { const c = s.children.get(id); if (c) return c; } return []; },
  };
}

// 화면에 보일 문서 본문: [글](경로.md)는 [[점|글]]로 바꾸고, `경로` 코드는 refs로 알려 준다
export function linkify(syn, body, fromDir = null) {
  const refs = {};
  for (const m of body.matchAll(/`([^`\n]{3,240})`/g)) {
    const t = syn.resolve(m[1], fromDir);
    if (t) refs[m[1]] = t;
  }
  const text = body.replace(/\[([^\]\n]+)\]\(([^)\s]+)\)/g, (all, label, href) => {
    if (/^https?:/i.test(href)) return all;
    const t = syn.resolve(href, fromDir);
    return t ? `[[${t}|${label}]]` : all;
  });
  return { text, refs };
}

// 참고 문서·폴더 하나를 문서 화면용으로
export function extDoc(syn, id) {
  const n = syn.node(id);
  if (!n) return null;
  const file = n.type === '참고' ? n.abs : n.readme;
  let raw = '';
  if (file) { try { raw = fs.readFileSync(file, 'utf8'); } catch { raw = ''; } }
  let body = raw.replace(/^﻿?---\r?\n[\s\S]*?\r?\n---\r?\n?/, '');
  if (n.type === '폴더') {
    const kids = syn.children(id).map(syn.node).filter(Boolean);
    const dirsFirst = [...kids.filter((k) => k.type === '폴더'), ...kids.filter((k) => k.type !== '폴더')];
    if (kids.length) body += `${body.trim() ? '\n\n---\n\n' : ''}## 이 폴더 (${kids.length})\n\n${dirsFirst.map((k) => `- [[${k.id}|${k.type === '폴더' ? `${k.title}/` : k.title}]]`).join('\n')}\n`;
  }
  const { text, refs } = linkify(syn, body, file ? dirOf(file) : n.abs);
  return {
    name: id, rel: file ?? n.abs, readonly: true, raw,
    data: { type: n.type, title: n.title, dept: n.dept, path: n.abs },
    body: text, refs,
  };
}
