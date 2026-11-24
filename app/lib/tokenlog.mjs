// 하루 Claude 토큰 합계 기록 (기획서 §7.4): app/data/dash/tokens-daily.json
//   대화 기록이 하루 수 GB라 과거를 다시 셀 수 없다 → 서버가 켜져 있는 동안 10분마다, 23:59:30, 끌 때 그날 합계를 덮어쓴다.
//   같은 날의 total이 줄어드는 쓰기는 하지 않는다(다시 켠 직후 덜 센 값이 완성된 값을 깎지 않게). partial 값은 그날 기록이 없을 때만.
//   쓰기는 비동기, 임시 파일 → 이름 바꾸기. 400일 넘은 날은 지운다.
import fs from 'node:fs';
import path from 'node:path';

const pad = (n) => String(n).padStart(2, '0');
const dayOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const atOf = (d) => `${dayOf(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
const KEEP_DAYS = 400;

export function createTokenLog({ file, snapshot, now = () => new Date(), every = 10 * 60_000 }) {
  let cache = null;   // { version, days }
  let writing = Promise.resolve();
  let timer = null, nightly = null;

  // 파일이 바뀌었으면(과거 채우기 스크립트 scripts/tokens-backfill.mjs가 썼으면) 다시 읽는다 — 옛 내용으로 덮어쓰지 않게
  let cacheMtime = -1;
  async function load() {
    let mtime = -1;
    try { mtime = (await fs.promises.stat(file)).mtimeMs; } catch { /* 아직 없음 */ }
    if (cache && mtime === cacheMtime) return cache;
    try { cache = JSON.parse(await fs.promises.readFile(file, 'utf8')); } catch { cache = null; }
    if (!cache || typeof cache.days !== 'object') cache = { version: 1, days: {} };
    cacheMtime = mtime;
    return cache;
  }

  // 지금 합계를 적는다 → { saved, day }
  function save() {
    writing = writing.then(async () => {
      const s = snapshot?.();
      if (!s?.today) return { saved: false, reason: '사용량 없음' };
      const t = now();
      // 날짜는 집계한 때 기준 — 자정 직전에 센 값을 자정 직후에 저장해도 다음 날로 넣지 않게 (코덱스 리뷰 #3)
      const counted = Number.isFinite(s.at) ? new Date(s.at) : t;
      const d = dayOf(counted);
      if (dayOf(counted) !== dayOf(t) && s.partial) return { saved: false, reason: '어제 집계가 덜 됨' };
      const data = await load();
      const old = data.days[d];
      const day = {
        input: s.today.input ?? 0, output: s.today.output ?? 0, cacheRead: s.today.cacheRead ?? 0, cacheWrite: s.today.cacheWrite ?? 0,
        total: s.today.total ?? 0, calls: s.today.calls ?? 0, sessions: s.sessions?.length ?? 0,
        models: Object.fromEntries((s.models ?? []).map((m) => [m.model, { total: m.total, calls: m.calls }])),
        at: atOf(counted), partial: !!s.partial,
      };
      if (old && day.total < old.total) return { saved: false, reason: '기존 값이 더 큼', day: old };
      if (old && day.partial && !old.partial) return { saved: false, reason: '세는 중', day: old };
      // 쓰기 직전에 파일을 한 번 더 본다 — 그 사이 과거 채우기 스크립트가 쓴 것을 옛 내용으로 덮지 않게 (코덱스 리뷰 #2)
      const fresh = await load();
      const prev = fresh.days[d];
      if (prev && day.total < prev.total) return { saved: false, reason: '기존 값이 더 큼', day: prev };
      fresh.days[d] = day;
      const cut = dayOf(new Date(t.getTime() - KEEP_DAYS * 86400_000));
      for (const k of Object.keys(fresh.days)) if (k < cut) delete fresh.days[k];
      await fs.promises.mkdir(path.dirname(file), { recursive: true });
      const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;   // 쓰는 쪽마다 다른 임시 파일
      await fs.promises.writeFile(tmp, JSON.stringify(fresh));
      await fs.promises.rename(tmp, file);
      try { cacheMtime = (await fs.promises.stat(file)).mtimeMs; } catch { /* 다음에 다시 읽으면 된다 */ }
      return { saved: true, day };
    }).catch((e) => ({ saved: false, reason: e.message }));
    return writing;
  }

  // 화면용: 최근 60일 (오래된 날이 앞)
  async function read() {
    const data = await load();
    const keys = Object.keys(data.days).sort();
    const days = keys.slice(-60).map((d) => ({ d, ...data.days[d] }));
    return { since: keys[0] ?? null, days };
  }

  function start() {
    timer = setInterval(() => { save(); }, every); timer.unref?.();
    // 매일 23:59:30
    const arm = () => {
      const t = now();
      const at = new Date(t.getFullYear(), t.getMonth(), t.getDate(), 23, 59, 30);
      if (at <= t) at.setDate(at.getDate() + 1);
      nightly = setTimeout(() => { save().finally(arm); }, at - t); nightly.unref?.();
    };
    arm();
    setTimeout(() => save(), 30_000).unref?.();   // 켜고 30초 뒤 한 번 (토큰 집계가 한 바퀴 돈 뒤)
  }
  const stop = () => { clearInterval(timer); clearTimeout(nightly); };

  return { save, read, start, stop };
}
