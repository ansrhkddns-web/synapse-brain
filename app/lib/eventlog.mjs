// 사건 장부 (대시보드 기획서 §9.2-2): 진행 로그 한 줄이 쓰일 때마다 정확한 날짜·시각을 따로 남긴다.
//   작업 파일의 진행 로그는 "- HH:MM 내용"뿐이라 날짜를 추정해야 했다(하루 넘게 쉬었다 이어 쓴 줄은 앞 날짜로 잡힘).
//   store.appendLog가 쓸 때 { t: 'YYYY-MM-DDTHH:MM:SS', task, hm: 'HH:MM', h: 내용 해시 } 한 줄을 app/data/dash/events-YYYY-MM.jsonl에.
//   대시보드는 (작업, HH:MM, 내용 해시)가 같은 장부 줄이 있으면 그 날짜를 쓰고, 없으면 추정한다(장부 전 기록).
//   쓰기는 비동기·차례대로(appendFile). 보관함 밖이라 보관함 감시를 건드리지 않는다.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const pad = (n) => String(n).padStart(2, '0');
const stampSec = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
// 진행 로그 줄 내용의 짧은 해시 (줄바꿈·앞뒤 공백은 store.appendLog와 같은 규칙으로 다듬은 뒤)
export const lineHash = (text) => crypto.createHash('sha1').update(String(text).replace(/\s*\n\s*/g, ' ').trim()).digest('hex').slice(0, 10);
const FILE = /^events-\d{4}-\d{2}\.jsonl$/;

export function createEventLog({ dir }) {
  let chain = Promise.resolve();
  const cache = new Map();   // 파일 → { mtime, size, rows }

  // 한 줄 남기기 (기다리지 않아도 된다 — 차례대로 쓰인다)
  function append({ at, task, hm, text }) {
    const t = at instanceof Date ? at : new Date(at);
    const row = { t: stampSec(t), task, hm, h: lineHash(text) };
    const file = path.join(dir, `events-${row.t.slice(0, 7)}.jsonl`);
    chain = chain.then(async () => {
      await fs.promises.mkdir(dir, { recursive: true });
      await fs.promises.appendFile(file, `${JSON.stringify(row)}\n`);
    }).catch((e) => console.error('사건 장부 쓰기 실패', e.message));
    return chain;
  }

  // 전부 읽기 → Map(작업 id → [{ t, hm, h }]) — 파일이 바뀐 것만 다시 읽는다
  // 파일이 자라면 늘어난 만큼만 읽는다 (예전엔 한 줄이 붙을 때마다 그달 파일 전체를 다시 파싱 — 코덱스 리뷰 #7).
  //   줄어들었거나 다른 내용으로 바뀌었으면(크기가 작아짐) 처음부터. 덜 끝난 마지막 줄은 다음에 이어 붙인다.
  //   결과도 바뀐 게 없으면 지난 것을 그대로 돌려준다
  let last = null, lastSig = '';
  async function read() {
    let names = [];
    try { names = (await fs.promises.readdir(dir)).filter((n) => FILE.test(n)).sort(); } catch { return { byTask: new Map(), since: null, rows: 0 }; }
    let changed = false;
    for (const n of names) {
      const file = path.join(dir, n);
      let st; try { st = await fs.promises.stat(file); } catch { continue; }
      let c = cache.get(file);
      if (c && c.size === st.size && c.mtime === st.mtimeMs) continue;
      if (!c || st.size < c.size) c = { mtime: 0, size: 0, rows: [], rest: '' };
      const len = st.size - c.size;
      if (len > 0) {
        const fh = await fs.promises.open(file, 'r');
        try {
          const buf = Buffer.alloc(len);
          const { bytesRead } = await fh.read(buf, 0, len, c.size);
          const text = c.rest + buf.toString('utf8', 0, bytesRead);
          const lines = text.split('\n');
          c.rest = lines.pop();
          for (const line of lines) { if (!line.startsWith('{')) continue; try { c.rows.push(JSON.parse(line)); } catch { /* 깨진 줄 */ } }
        } finally { await fh.close(); }
      }
      c.size = st.size; c.mtime = st.mtimeMs;
      cache.set(file, c);
      changed = true;
    }
    for (const k of cache.keys()) if (!names.includes(path.basename(k))) { cache.delete(k); changed = true; }
    const sig = [...cache.values()].map((c) => c.rows.length).join(',');
    if (last && !changed && sig === lastSig) return last;
    const byTask = new Map();
    let rows = 0, since = null;
    for (const c of cache.values()) for (const r of c.rows) {
      if (!r.task || !r.t) continue;
      (byTask.get(r.task) ?? byTask.set(r.task, []).get(r.task)).push(r); rows++;
      const d = String(r.t).slice(0, 10); if (!since || d < since) since = d;   // 장부가 시작된 날 = 가장 이른 줄의 날짜
    }
    last = { byTask, since, rows }; lastSig = sig;
    return last;
  }


  return { append, read, flush: () => chain };
}
