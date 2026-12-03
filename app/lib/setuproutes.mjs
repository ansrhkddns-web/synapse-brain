// /api/setup/* 경로 모음 — 처음 세팅 마법사가 부른다. server.mjs는 mountSetup(route, deps) 한 줄로 붙인다.
import { StoreError } from './store.mjs';
import { PROTECTED } from './setup.mjs';
import { DEFAULT_MODEL } from './runner.mjs';

const MODEL_RE = /^claude-[a-z0-9.-]{3,60}$/;

export function mountSetup(route, { setup, setupAi, hookSetup, store, emit = () => {} }) {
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

  route('GET', '/api/setup/ai', async () => {
    const [claude, codex] = await Promise.all([setupAi.claude(), setupAi.codex()]);
    return { claude, codex, models: setupAi.models(), defaultModel: defaultModel(), hooks: hookSetup.status() };
  });
  route('GET', '/api/setup/tools', async () => ({ tools: await setupAi.tools() }));
  write('POST', '/api/setup/ai/login', () => setupAi.login());
  write('POST', '/api/setup/ai/test', async (req) => setupAi.test((await body(req)).model));
  write('POST', '/api/setup/ai/model', async (req) => {
    const { model } = await body(req);
    if (!MODEL_RE.test(String(model ?? ''))) throw new StoreError('모델 이름은 claude-로 시작하는 영문·숫자·점·빼기 3~60자');
    setup.setModel(model);
    return { defaultModel: defaultModel() };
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
