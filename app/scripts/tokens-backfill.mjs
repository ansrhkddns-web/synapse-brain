// 토큰 과거 채우기 (대시보드 기획서 §9.2-6): 지난 대화 기록에서 날마다 Claude 토큰 합계를 세어 app/data/dash/tokens-daily.json에 채운다.
//   서버는 오늘 것만 센다(대화 기록이 하루 수 GB). 이 스크립트는 사람이 한 번 돌리는 것 — 낮은 우선순위로 줄 단위로 흘려 읽는다.
//   세는 규칙은 서버(lib/tokens.mjs usageOf)와 같다: assistant 응답의 usage, 같은 응답(message.id + requestId)은 한 번만. 서브에이전트 기록도 센다.
//   쓰기 규칙: 날짜마다 기존 total보다 클 때만 덮는다(줄이지 않는다). 채운 날은 backfill: true.
//
//   node scripts/tokens-backfill.mjs [--since 2026-11-01] [--until 2026-11-23] [--dry-run] [--projects <폴더>] [--out <파일>]
//     기본: 기록 전체, 어제까지(오늘은 서버가 센다)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { usageOf } from '../lib/tokens.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const arg = (name, def = null) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : def; };
const pad = (n) => String(n).padStart(2, '0');
const dayOf = (t) => { const d = new Date(t); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const yesterday = dayOf(Date.now() - 86400_000);

const projectsDir = arg('--projects', path.join(os.homedir(), '.claude', 'projects'));
const out = arg('--out', path.join(here, '..', 'data', 'dash', 'tokens-daily.json'));
const since = arg('--since', '0000-00-00');
const until = arg('--until', yesterday);
const dry = process.argv.includes('--dry-run');

// 낮은 우선순위 (다른 일을 밀어내지 않게)
try { os.setPriority(0, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch { /* 못 바꿔도 된다 */ }

// 기록 파일 목록 — 마지막 수정이 since보다 이른 파일은 건너뛴다
function listFiles() {
  const list = [];
  for (const d of fs.readdirSync(projectsDir, { withFileTypes: true })) {
    if (!d.isDirectory()) continue;
    const dir = path.join(projectsDir, d.name);
    const add = (file) => { try { const st = fs.statSync(file); if (dayOf(st.mtimeMs) >= since) list.push({ file, size: st.size }); } catch { /* 지워진 사이 */ } };
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.isFile() && e.name.endsWith('.jsonl')) add(path.join(dir, e.name));
      // 서브에이전트 기록 (<세션 id>/subagents/agent-*.jsonl) — 서버 집계(lib/tokens.mjs)와 같은 범위
      else if (e.isDirectory()) { try { for (const n of fs.readdirSync(path.join(dir, e.name, 'subagents'))) if (n.endsWith('.jsonl')) add(path.join(dir, e.name, 'subagents', n)); } catch { /* 없음 */ } }
    }
  }
  return list;
}

async function main() {
  const files = listFiles();
  const total = files.reduce((s, f) => s + f.size, 0);
  console.log(`기록 파일 ${files.length}개 · ${(total / 1e9).toFixed(2)}GB · 기간 ${since === '0000-00-00' ? '처음' : since} ~ ${until}${dry ? ' · 미리 보기(쓰지 않음)' : ''}`);
  const seen = new Set();
  const days = new Map();   // 날짜 → { input, output, cacheRead, cacheWrite, total, calls, sessions:Set, models:Map }
  let read = 0, n = 0, lastPct = -1;
  const t0 = Date.now();
  for (const { file, size } of files) {
    const rl = readline.createInterface({ input: fs.createReadStream(file, { highWaterMark: 1 << 20 }), crlfDelay: Infinity });
    for await (const line of rl) {
      if (line.length > 8 * 1024 * 1024 || !line.includes('"usage"')) continue;
      const u = usageOf(line);
      if (!u || seen.has(u.key)) continue;
      seen.add(u.key);
      const d = dayOf(u.t);
      if (d < since || d > until) continue;
      const x = days.get(d) ?? days.set(d, { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0, calls: 0, sessions: new Set(), models: new Map() }).get(d);
      x.input += u.input; x.output += u.output; x.cacheRead += u.cacheRead; x.cacheWrite += u.cacheWrite;
      const sum = u.input + u.output + u.cacheRead + u.cacheWrite;
      x.total += sum; x.calls += 1;
      if (u.session) x.sessions.add(u.session);
      const m = x.models.get(u.model) ?? x.models.set(u.model, { total: 0, calls: 0 }).get(u.model);
      m.total += sum; m.calls += 1;
    }
    read += size; n++;
    const pct = Math.floor((read / total) * 100);
    if (pct >= lastPct + 10 || n === files.length) { lastPct = pct; console.log(`  읽음 ${pct}% (${n}/${files.length}) · ${Math.round((Date.now() - t0) / 1000)}초`); }
  }

  // 기존 파일에 합치기 — 줄이는 쓰기는 하지 않는다
  let data = { version: 1, days: {} };
  try { data = JSON.parse(fs.readFileSync(out, 'utf8')); data.days ??= {}; } catch { /* 처음 */ }
  const pad2 = (s, w) => String(s).padStart(w);
  let wrote = 0, kept = 0;
  console.log('\n날짜         합계(토큰)        호출   세션  처리');
  for (const [d, x] of [...days.entries()].sort()) {
    const old = data.days[d];
    const row = {
      input: x.input, output: x.output, cacheRead: x.cacheRead, cacheWrite: x.cacheWrite, total: x.total, calls: x.calls, sessions: x.sessions.size,
      models: Object.fromEntries([...x.models.entries()].filter(([k, v]) => v.total > 0 && !k.startsWith('<')).sort((a, b) => b[1].total - a[1].total)),
      at: `${d}T23:59`, partial: false, backfill: true,
    };
    const take = !old || row.total > old.total;
    if (take) { data.days[d] = row; wrote++; } else kept++;
    console.log(`${d}  ${pad2(x.total.toLocaleString('ko-KR'), 16)}  ${pad2(x.calls, 6)}  ${pad2(x.sessions.size, 5)}  ${take ? (old ? '덮음(더 큼)' : '채움') : '그대로(기존 값이 같거나 큼)'}`);
  }
  if (dry) { console.log(`\n미리 보기: ${wrote}일 채울 것 · ${kept}일 그대로. --dry-run을 빼면 씁니다.`); return; }
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const tmp = `${out}.${process.pid}.${Date.now()}.tmp`;   // 서버와 다른 임시 파일 (코덱스 리뷰 #2)
  fs.writeFileSync(tmp, JSON.stringify(data));
  fs.renameSync(tmp, out);
  console.log(`\n${wrote}일 채움 · ${kept}일 그대로 → ${out}`);
}

main().catch((e) => { console.error('과거 채우기 실패:', e.message); process.exit(1); });
