// 엔진 등록·찾기·감지 모음. 서버는 createEngines() 하나를 만들어 runner·setupai·보조 기능·세팅 경로에 넘긴다.
//   감지는 실제 AI 호출을 하지 않는다(사용량 0): 실행 파일 존재·버전·상태 명령의 끝 코드와 정해진 낱말만.
import { StoreError } from '../store.mjs';
import { createClaudeEngine } from './claude.mjs';
import { createCodexEngine } from './codex.mjs';
import { createAgyEngine } from './agy.mjs';

export const ENGINE_IDS = ['claude', 'codex', 'agy'];        // 이 순서가 추천 순서다
export const ENGINE_LABEL = { claude: 'Claude', codex: 'Codex', agy: 'Antigravity' };
export const ACCESS = ['read', 'workspace', 'full'];
const DETECT_MS = 12_000;

// caps → 화면 문구 (화면은 받은 글을 그대로 쓴다)
export function capNotes(engine) {
  const c = engine?.caps ?? {};
  const out = [];
  if (c.permissionCard === false) out.push('권한 결정 카드 없음 — 「쓰기 범위」로 대신해요');
  if (c.vaultGuard === 'after') out.push('보관함 보호는 실행 뒤 검사로 해요 (직접 고친 파일은 되돌림)');
  if (c.cost === false) out.push('비용 추정 없음 — 토큰만 보여요');
  if (c.outsideHooks === false) out.push('바깥 세션 멈추기·지시 잇기 없음');
  if (c.tokens === false) out.push('토큰 집계 없음');
  for (const n of engine?.notes?.() ?? []) if (!/^Codex CLI의 비대화형/.test(n)) out.push(n);
  return out;
}

// 쓸 수 있는 엔진 = 설치됐고 로그인이 확인된 것
export const usable = (d) => !!d && d.installed === true && d.loggedIn === true;

export function suggest(detected = []) {
  const order = (xs) => [...xs].sort((a, b) => ENGINE_IDS.indexOf(a.id) - ENGINE_IDS.indexOf(b.id));
  const ok = order(detected.filter(usable));
  if (ok.length) return ok[0].id;
  const inst = order(detected.filter((d) => d.installed));
  return inst[0]?.id ?? null;
}

export function createEngines({ appDir, home, env = process.env, exec, spawnFn, platform = process.platform, now = () => Date.now(), queryFn, extra = [], builtins = true, agyVerifiedAt = () => null, onOnceThread = () => {}, detectMs = DETECT_MS } = {}) {
  const dep = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
  const list0 = builtins ? [
    createClaudeEngine(dep({ appDir, queryFn, exec, spawnFn, now, env })),
    createCodexEngine(dep({ env, exec, spawnFn, platform, now, onOnceThread })),
    createAgyEngine(dep({ env, spawnFn, platform, now, verifiedAt: agyVerifiedAt, ...(exec ? { exec } : {}) })),
  ] : [];
  // extra는 같은 id의 기본 엔진을 갈아 끼운다 (시험의 가짜 엔진)
  const byId = new Map(list0.map((e) => [e.id, e]));
  for (const e of extra) byId.set(e.id, e);
  const engines = [...byId.values()];

  function get(id) {
    const e = byId.get(id);
    if (!e) throw new StoreError(`모르는 엔진: ${String(id).slice(0, 20)}`, 400);
    return e;
  }

  async function detectOne(e, fresh) {
    if (fresh) e.clearCache?.();
    const base = { id: e.id, label: e.label, maker: e.maker, kind: e.kind, caps: e.caps };
    const work = (async () => {
      const d = await e.detect({ fresh });
      const s = d.installed ? await e.status({ fresh }) : { loggedIn: false, method: null, error: null };
      return { ...d, ...s, error: d.error ?? s.error ?? null };
    })();
    let timer;
    const late = new Promise((resolve) => { timer = setTimeout(() => resolve({ installed: null, path: null, version: null, source: null, loggedIn: null, method: null, error: '확인이 오래 걸려요' }), detectMs); timer.unref?.(); });
    try {
      const r = await Promise.race([work.catch((err) => ({ installed: false, loggedIn: null, error: String(err?.message ?? err).slice(0, 120) })), late]);
      return { ...base, ...r, usable: usable(r) };
    } finally { clearTimeout(timer); }
  }

  return {
    get,
    has: (id) => byId.has(id),
    list: () => engines,
    detectAll: ({ fresh = false } = {}) => Promise.all(engines.map((e) => detectOne(e, fresh))),
    detect: (id, opts = {}) => detectOne(get(id), !!opts.fresh),
    suggest,
    capNotes,
  };
}
