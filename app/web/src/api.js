// 두뇌 서버 API (app/README.md의 표와 같다)
// 읽기(GET)는 30초가 넘으면 끊는다 — 서버가 멈춘 동안 화면의 갱신 줄이 영영 잠기지 않게
const GET_TIMEOUT = 30_000;
async function call(method, url, body) {
  const ctl = method === 'GET' ? new AbortController() : null;
  const timer = ctl ? setTimeout(() => ctl.abort(), GET_TIMEOUT) : null;
  try {
    const r = await fetch(url, {
      method,
      headers: body ? { 'content-type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined,
      signal: ctl?.signal,
    });
    // 본문을 받다 끊긴 것(시간 초과)은 오류로 올린다. 성공 응답의 JSON이 깨졌으면 빈 값을 정상으로 넘기지 않는다
    let json;
    try { json = await r.json(); } catch (e) {
      if (e?.name === 'AbortError') throw e;
      if (r.ok) throw new Error('서버 응답을 읽지 못함');
      json = {};
    }
    // 상태 코드를 오류에 붙인다 — 처음 세팅 화면이 409(그 사이 문서가 바뀜)를 따로 다룬다
    if (!r.ok) throw Object.assign(new Error(json.error || `${r.status} ${r.statusText}`), { status: r.status });
    return json;
  } catch (e) {
    if (e?.name === 'AbortError') throw new Error('서버 응답이 30초 넘게 없음');
    throw e;
  } finally { clearTimeout(timer); }
}

const enc = encodeURIComponent;

export const api = {
  state: () => call('GET', '/api/state'),
  task: (id) => call('GET', `/api/tasks/${enc(id)}`),
  messages: (id) => call('GET', `/api/tasks/${enc(id)}/messages`),
  createTask: (body) => call('POST', '/api/tasks', body),
  send: (id, text) => call('POST', `/api/tasks/${enc(id)}/messages`, { text }),
  setStatus: (id, status, note = null) => call('POST', `/api/tasks/${enc(id)}/status`, { status, note }),
  rename: (id, title) => call('POST', `/api/tasks/${enc(id)}/title`, { title }),
  moveDept: (id, dept, unit = null) => call('POST', `/api/tasks/${enc(id)}/dept`, { dept, unit }),
  runNow: (id) => call('POST', `/api/tasks/${enc(id)}/run`, {}),
  stop: (id) => call('POST', `/api/tasks/${enc(id)}/stop`, {}),
  decision: (id) => call('GET', `/api/decisions/${enc(id)}`),
  answer: (id, choice, note) => call('POST', `/api/decisions/${enc(id)}`, { choice, note }),
  doc: (name) => call('GET', `/api/docs/${enc(name)}`),
  saveDoc: (name, raw) => call('PUT', `/api/docs/${enc(name)}`, { raw }),
  search: (q) => call('GET', `/api/search?q=${enc(q)}`),
  graph: () => call('GET', '/api/graph'),
  createUnit: (body) => call('POST', '/api/units', body),
  ask: (q) => call('POST', '/api/ask', { q }),
  // 기억 기록(주인말·검수판정·세션지시) 항목: { days } 최근 며칠 · { name } 파일 하나
  memory: (q = {}) => call('GET', `/api/memory?${new URLSearchParams(q)}`),
  cards: () => call('GET', '/api/memory/cards'),
  memRank: () => call('GET', '/api/memory/rank'),
  learn: () => call('GET', '/api/learn'),
  learnAdd: (b) => call('POST', '/api/learn', b),
  learnExtract: (date) => call('POST', '/api/learn/extract', date ? { date } : {}),
  learnPropose: () => call('POST', '/api/learn/propose', {}),
  learnState: (id, status) => call('POST', `/api/learn/state/${enc(id)}`, { status }),
  memMark: (id, mark) => call('POST', `/api/memory/rank/${enc(id)}`, { mark }),
  patchCard: (id, patch) => call('POST', `/api/memory/cards/${enc(id)}`, patch),
  propose: (date) => call('POST', '/api/memory/propose', { date }),
  usage: () => call('GET', '/api/usage'),
  activity: () => call('GET', '/api/activity'),
  // 바깥 세션 제어 (훅으로 연결된 세션): { stop: true } · { message }
  controlSession: (id, body) => call('POST', `/api/activity/sessions/${enc(id)}/control`, body),
  // 취소: message(메시지 id)를 주면 그 지시 하나만, 없으면 대기 명령 전부
  cancelSession: (id, message = null) => call('POST', `/api/activity/sessions/${enc(id)}/cancel`, message ? { message } : {}),
  // 데스크: 세션 통합 조회 · 내 차례 · 증거 · 판정 · 칩 글
  sessions: () => call('GET', '/api/sessions'),
  attention: () => call('GET', '/api/attention'),
  evidence: (id) => call('GET', `/api/tasks/${enc(id)}/evidence`),
  review: (id, verdict, answer, note = null) => call('POST', `/api/tasks/${enc(id)}/review`, { verdict, answer, ...(note ? { note } : {}) }),
  chips: () => call('GET', '/api/chips'),
  // 공정 실행기
  processRun: (id) => call('POST', `/api/processes/${enc(id)}/run`, {}),
  processApprove: (id, note) => call('POST', `/api/processes/${enc(id)}/approve`, { note: note || undefined }),
  processRetry: (id, note) => call('POST', `/api/processes/${enc(id)}/retry`, { note: note || undefined }),
  processNext: (id) => call('POST', `/api/processes/${enc(id)}/next`, {}),
  processStop: (id) => call('POST', `/api/processes/${enc(id)}/stop`, {}),
  today: () => call('GET', '/api/today'),
  todayDone: (id, undo = false) => call('POST', '/api/today/done', { id, undo }),
  todaySkip: (id) => call('POST', '/api/today/done', { id, skip: true }),
  todayAsk: (id, text) => call('POST', '/api/today/ask', { id, text }),
  taxcal: () => call('GET', '/api/taxcal'),
  taxcalDone: (company, key, done) => call('POST', '/api/taxcal/done', { company, key, done }),
  unitCommand: (unit, name) => call('POST', '/api/units/command', { unit, name }),
  processStage: (id, stage) => call('POST', `/api/processes/${enc(id)}/stage`, { stage }),
  tokens: () => call('GET', '/api/tokens'),
  dash: (range = 'week', dept = null) => call('GET', `/api/dash?range=${enc(range)}${dept ? `&dept=${enc(dept)}` : ''}`),
  notify: () => call('GET', '/api/notify'),
  notifyTest: () => call('POST', '/api/notify/test', {}),
  processItem: (id, item, go, slug) => call('POST', `/api/processes/${enc(id)}/item`, { item, go, slug: slug || undefined }),
  stopProgram: (key) => call('POST', '/api/activity/programs/stop', { key }),
  // 처음 세팅 (docs/처음세팅/2_설계서_페이블.md 4절)
  setupStatus: () => call('GET', '/api/setup/status'),
  setupSave: (patch) => call('PUT', '/api/setup/state', patch),
  setupLater: () => call('POST', '/api/setup/dismiss', {}),
  setupDone: () => call('POST', '/api/setup/complete', {}),
  // AI 연결 (멀티엔진 설계서 9.4) — 엔진 인자를 안 주면 지금 동작(Claude)
  setupAi: (opts = {}) => call('GET', `/api/setup/ai${opts.fresh ? '?fresh=1' : ''}`),
  setupTools: () => call('GET', '/api/setup/tools'),
  setupLogin: (engine) => call('POST', '/api/setup/ai/login', engine ? { engine } : {}),
  // 옛 호출 setupTest(model) — 인자가 하나면 모델로 본다
  setupTest: (...a) => {
    const [engine, model] = a.length >= 2 ? a : [undefined, a[0]];
    return call('POST', '/api/setup/ai/test', engine ? { engine, model } : { model });
  },
  setupModel: (model, engine) => call('POST', '/api/setup/ai/model', engine ? { engine, model } : { model }),
  setupEngine: (engine, noticed = false) => call('POST', '/api/setup/ai/engine', noticed ? { engine, noticed: true } : { engine }),
  setupAccess: (engine, access, confirm = false) => call('POST', '/api/setup/ai/access', confirm ? { engine, access, confirm: true } : { engine, access }),
  setupAuto: () => call('POST', '/api/setup/ai/auto', {}),
  // confirm: true는 화면의 확인 창을 거쳤다는 표시 (없으면 서버가 400)
  setupHooks: (action) => call('POST', '/api/setup/hooks', { action, confirm: true }),
  setupPresets: () => call('GET', '/api/setup/presets'),
  setupDepts: () => call('GET', '/api/setup/depts'),
  setupChief: (body) => call('POST', '/api/setup/chief', body),
  setupPlan: (input) => call('POST', '/api/setup/depts/plan', input),
  setupApply: (body) => call('POST', '/api/setup/depts/apply', body),
  setupUndo: () => call('POST', '/api/setup/depts/undo', {}),
  setupSuggest: (about) => call('POST', '/api/setup/suggest', { about }),
  setupDirs: (path = '') => call('GET', `/api/setup/dirs?path=${enc(path)}`),
  setupMkdir: (parent, name) => call('POST', '/api/setup/dirs', { parent, name }),
  setupExtras: () => call('GET', '/api/setup/extras'),
  timeline: (dept, task, limit = null, date = null) => call('GET', `/api/timeline?${dept ? `dept=${enc(dept)}&` : ''}${task ? `task=${enc(task)}&` : ''}${date ? `date=${enc(date)}&` : ''}${limit ? `limit=${limit}` : ''}`),
};

// 처음 세팅 열기 (톱니·팔레트·사이드바 +): 들어오기 전 주소를 적어 두고 닫으면 그리로 돌아간다
export function openSetup(only = null) {
  try { if (!location.hash.startsWith('#/setup')) sessionStorage.setItem('brain.setup.from', location.hash || '#/'); } catch { /* 저장 못 해도 됨 */ }
  location.hash = only ? `#/setup/${only}` : '#/setup';
}

// 서버 이벤트 구독. 연결(EventSource)은 하나를 여럿이 나눠 쓴다 — 끊기면 브라우저가 알아서 다시 붙는다
const EVENTS = ['task', 'text', 'tool', 'decision', 'runtime', 'result', 'vault', 'process', 'session', 'activity'];
const listeners = new Set();
let source = null;
let opened = false;
function connect() {
  source = new EventSource('/api/events');
  for (const name of EVENTS) {
    source.addEventListener(name, (e) => {
      let data = {};
      try { data = JSON.parse(e.data); } catch { /* 깨진 사건은 빈 것으로 */ }
      for (const fn of [...listeners]) fn(name, data);
    });
  }
  source.onopen = () => { opened = true; for (const fn of [...listeners]) fn('open', {}); };
  source.onerror = () => { opened = false; for (const fn of [...listeners]) fn('error', {}); };
}
export function subscribe(onEvent) {
  listeners.add(onEvent);
  if (!source) connect();
  else if (opened) setTimeout(() => listeners.has(onEvent) && onEvent('open', {}), 0);
  return () => {
    listeners.delete(onEvent);
    if (!listeners.size && source) { source.close(); source = null; opened = false; }
  };
}
