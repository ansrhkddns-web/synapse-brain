// /api/setup/* 경로 모음 — 처음 세팅 마법사가 부른다. server.mjs는 mountSetup(route, deps) 한 줄로 붙인다.
import { StoreError } from './store.mjs';
import { PROTECTED } from './setup.mjs';
import { DEFAULT_MODEL } from './runner.mjs';
import path from 'node:path';
import { ENGINE_IDS, ENGINE_LABEL, ACCESS, capNotes, suggest as suggestEngine, usable as usableOf } from './engines/index.mjs';
import { CLI_DEFAULT } from './engines/models.mjs';

const MODEL_RE = /^claude-[a-z0-9.-]{3,60}$/;

export function mountSetup(route, { setup, setupAi, hookSetup, store, emit = () => {}, engines = null, root = store?.root }) {
  // 쓰는 요청은 이 서버 화면(또는 개발 서버 5173)에서 온 것만. Origin 머리말이 없으면(명령줄·시험) 통과
  const guard = (req) => {
    const origin = req.headers.origin;
    if (!origin) return;
    const port = String(req.headers.host ?? '').split(':')[1] ?? '';
    const ok = [`http://127.0.0.1:${port}`, `http://localhost:${port}`, 'http://127.0.0.1:5173', 'http://localhost:5173'];
    if (!ok.includes(origin)) throw new StoreError('다른 곳에서 온 요청은 받지 않아요', 403);
  };
  const write = (method, pattern, fn) => route(method, pattern, async (req, m, res) => { guard(req); return fn(req, m, res); });
  const body = async (req) => (await req.json()) ?? {};
  const changed = (rels) => emit('vault', { changed: rels ?? [] });
  const defaultModel = () => setup.readState().defaultModel ?? DEFAULT_MODEL;

  route('GET', '/api/setup/status', () => ({ ...setup.status(), preflight: setup.preflight() }));
  write('PUT', '/api/setup/state', async (req) => setup.patchState(await body(req)));
  write('POST', '/api/setup/dismiss', () => setup.dismiss());
  write('POST', '/api/setup/complete', () => setup.complete());

  // ── AI 연결 (멀티 엔진) ──
  // 보관함을 품은 작업 폴더의 부서 (Codex·agy는 미리 막지 못하고 실행 뒤 검사만 — 3.5)
  const unguarded = () => {
    const vault = path.resolve(root ?? store.root);
    return store.depts().filter((d) => {
      if (!d.workdir) return false;
      const r = path.relative(path.resolve(d.workdir), vault);
      return !r || (!r.startsWith('..') && !path.isAbsolute(r));
    }).map((d) => d.name);
  };
  const engineCfg = (id) => setup.readState().engines?.[id] ?? {};
  // 한 엔진 → 화면 칸 (9.4)
  async function engineCard(d, { claudeModel, codexLog, holds }) {
    const e = engines ? engines.get(d.id) : null;
    const cfg = engineCfg(d.id);
    let models = [];
    try { models = (await e?.models?.()) ?? []; } catch { models = []; }
    if (d.id !== 'claude' && !models.length) models = [CLI_DEFAULT];
    let lc = null;
    try { lc = await e?.loginCommand?.(); } catch { lc = null; }
    const hint = e?.installHint?.() ?? null;
    const card = {
      id: d.id, label: d.label ?? ENGINE_LABEL[d.id] ?? d.id, maker: d.maker ?? null,
      installed: d.installed ?? null, version: d.version ?? null, source: d.source ?? null, path: d.path ?? null,
      loggedIn: d.loggedIn ?? null, method: d.method ?? null, error: d.error ?? null,
      usable: usableOf(d), isDefault: (setup.readState().engine ?? 'claude') === d.id,
      models, model: d.id === 'claude' ? claudeModel : (cfg.model ?? null),
      access: d.id === 'claude' ? null : (cfg.access ?? 'workspace'),
      caps: d.caps ?? e?.caps ?? {}, notes: e ? capNotes(e) : [],
      manual: { login: lc?.manual ?? null, install: hint?.url ?? null },
      ...(hint ? { installHint: { text: hint.text ?? null, url: hint.url ?? null } } : {}),
      unguarded: d.id === 'claude' ? [] : holds,
    };
    if (d.id === 'agy') { card.verifiedAt = cfg.verifiedAt ?? d.verifiedAt ?? null; card.noticed = !!cfg.noticed; }
    if (d.id === 'codex') card.log = { sessions: !!codexLog?.sessions };
    return card;
  }
  async function engineList(fresh) {
    const [claude, codex] = await Promise.all([setupAi.claude(), setupAi.codex()]);
    const holds = unguarded();
    const claudeModel = defaultModel();
    let detected;
    if (engines) detected = await engines.detectAll({ fresh });
    else detected = [{ id: 'claude', label: 'Claude', maker: 'Anthropic', installed: true, version: null, source: 'bundled', loggedIn: claude.loggedIn ?? null, method: claude.method ?? claude.authMethod ?? null, error: claude.error ?? null }];
    const list = await Promise.all(detected.map((d) => engineCard(d, { claudeModel, codexLog: codex, holds })));
    const st = setup.readState();
    return {
      claude, codex, models: setupAi.models(), defaultModel: claudeModel, hooks: hookSetup.status(),
      engines: list, engine: st.engine ?? null, effective: st.engine ?? 'claude', suggested: suggestEngine(detected),
    };
  }
  route('GET', '/api/setup/ai', async (req) => engineList(req.url?.searchParams?.get('fresh') === '1'));
  const engineArg = (v) => {
    if (v == null || v === '') return 'claude';
    if (!ENGINE_IDS.includes(String(v))) throw new StoreError(`모르는 엔진: ${String(v).slice(0, 20)}`, 400);
    if (engines && !engines.has(String(v))) throw new StoreError(`이 PC에서 쓸 수 없는 엔진: ${v}`, 400);
    if (!engines && v !== 'claude') throw new StoreError(`이 PC에서 쓸 수 없는 엔진: ${v}`, 400);
    return String(v);
  };
  route('GET', '/api/setup/tools', async () => ({ tools: await setupAi.tools() }));
  write('POST', '/api/setup/ai/login', async (req) => {
    const engine = engineArg((await body(req).catch(() => ({}))).engine);
    const r = await setupAi.login(engine);
    return r ?? { started: true };
  });
  write('POST', '/api/setup/ai/test', async (req) => {
    const b = await body(req);
    const engine = engineArg(b.engine);
    return engine === 'claude' ? setupAi.test(b.model) : setupAi.test(b.model ?? null, engine);
  });
  write('POST', '/api/setup/ai/model', async (req) => {
    const b = await body(req);
    const engine = engineArg(b.engine);
    if (engine === 'claude') {
      // Claude는 지금처럼 문자열 필수
      if (!MODEL_RE.test(String(b.model ?? ''))) throw new StoreError('모델 이름은 claude-로 시작하는 영문·숫자·점·빼기 3~60자');
      setup.setModel(b.model);
      return { defaultModel: defaultModel(), engine, model: defaultModel() };
    }
    const model = setup.setEngineModel(engine, b.model == null || b.model === '' ? null : String(b.model));
    return { defaultModel: defaultModel(), engine, model };
  });
  // 기본 엔진 고르기: 쓸 수 없으면 409, agy는 약관 확인 창을 본 뒤에만(428)
  write('POST', '/api/setup/ai/engine', async (req) => {
    const b = await body(req);
    if (b.engine == null) { setup.setEngine(null); return { engine: null, effective: 'claude' }; }
    const engine = engineArg(b.engine);
    if (engine !== 'claude' || engines) {
      const d = engines ? await engines.detect(engine) : null;
      if (d && !usableOf(d)) throw new StoreError(`${ENGINE_LABEL[engine] ?? engine}은(는) 아직 쓸 수 없어요 — ${d.installed ? '로그인' : '설치'}을 먼저 해 주세요`, 409);
    }
    if (engine === 'agy') {
      if (b.noticed === true) setup.markNoticed('agy');
      else if (!engineCfg('agy').noticed) {
        throw new StoreError('Antigravity는 Google 계정의 이용 약관·데이터 정책을 따릅니다. 확인했다면 noticed: true로 다시 보내 주세요', 428);
      }
    }
    const saved = setup.setEngine(engine);
    return { engine: saved, effective: saved ?? 'claude' };
  });
  // 쓰기 범위 (Codex·agy): full은 확인 창을 거쳐야 한다
  write('POST', '/api/setup/ai/access', async (req) => {
    const b = await body(req);
    const engine = engineArg(b.engine);
    if (!ACCESS.includes(String(b.access))) throw new StoreError(`쓰기 범위는 ${ACCESS.join('·')} 중 하나`);
    if (b.access === 'full' && b.confirm !== true) throw new StoreError('확인(confirm: true)이 필요해요', 400);
    return { access: setup.setAccess(engine, b.access) };
  });
  // 자동 선택: 엔진이 비었고·세팅이 안 끝났고·쓸 수 있는 엔진이 정확히 하나일 때만 쓴다
  write('POST', '/api/setup/ai/auto', async () => {
    const st = setup.readState();
    const detected = engines ? await engines.detectAll() : [];
    const suggested = suggestEngine(detected);
    const ok = detected.filter(usableOf);
    if (st.engine == null && st.completedAt == null && ok.length === 1) {
      const id = ok[0].id;
      if (id === 'agy' && !engineCfg('agy').noticed) return { engine: null, picked: false, suggested };   // 약관 확인은 사람이
      setup.setEngine(id);
      return { engine: id, picked: true, suggested };
    }
    return { engine: st.engine ?? null, picked: false, suggested };
  });
  // 확인 창을 거치지 않은 호출이 설정 파일을 고치지 못하게 confirm: true가 있어야 한다
  write('POST', '/api/setup/hooks', async (req) => {
    const { action, confirm } = await body(req);
    if (confirm !== true) throw new StoreError('확인(confirm: true)이 필요해요', 400);
    if (action === 'install') hookSetup.install();
    else if (action === 'remove') hookSetup.remove();
    else throw new StoreError('action은 install·remove');
    setup.setHooksBySetup(action === 'install');
    return hookSetup.status();
  });

  route('GET', '/api/setup/presets', () => setup.presets());
  route('GET', '/api/setup/depts', () => ({ depts: setup.listDepts(), protected: PROTECTED }));
  write('POST', '/api/setup/chief', async (req) => {
    const { profile, workRoot, dry, hash } = await body(req);
    if (dry) return setup.planChief(profile, workRoot);
    if (!hash) throw new StoreError('계획의 hash가 필요해요');
    const r = await setup.applyChief(profile, workRoot, hash);
    changed(r.changed);
    return r;
  });
  write('POST', '/api/setup/depts/plan', async (req) => setup.planDepts(await body(req)));
  write('POST', '/api/setup/depts/apply', async (req) => {
    const { hash, confirmed = [], ...input } = await body(req);
    const r = await setup.applyDepts(input, { hash, confirmed });
    changed(r.changed);
    return r;
  });
  write('POST', '/api/setup/depts/undo', async () => {
    const r = await setup.undoLast();
    if (r.ok) changed(r.changed);
    return r;
  });
  write('POST', '/api/setup/suggest', async (req) => {
    const { about } = await body(req);
    const depts = store.depts();
    return setupAi.suggest(about, {
      existing: depts.map((d) => d.name),
      presetNames: Object.keys(setup.presets().depts ?? {}),
      usedColors: depts.map((d) => d.color).filter(Boolean),
      workdirOf: setup.workdirOf,
    });
  });
  route('GET', '/api/setup/dirs', (req) => setup.dirs(req.url.searchParams.get('path') ?? ''));
  write('POST', '/api/setup/dirs', async (req) => { const { parent, name } = await body(req); return setup.makeDir(parent, name); });
  route('GET', '/api/setup/extras', () => setupAi.extras());
}
