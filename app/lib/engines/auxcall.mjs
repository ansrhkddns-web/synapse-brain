// 보조 기능(기억 묻기·카드 후보·배움 뽑기)이 쓸 엔진 고르기.
//   engines가 없거나 기본 엔진이 Claude(SDK)면 null → 부르는 쪽이 지금 SDK 경로 그대로 돈다.
//   CLI 엔진이면 그 엔진의 once(읽기만 · 도구 서버 없음)로 돌린다.
import { ENGINE_LABEL } from './index.mjs';

export function auxEngine(engines, engineOf) {
  if (!engines) return null;
  const id = engineOf?.() ?? 'claude';
  if (!id || id === 'claude' || !engines.has(id)) return null;
  const e = engines.get(id);
  return e.kind === 'cli' ? e : null;
}

// once 한 번 → 글. 실패하면 status 502 오류 (화면에 한국어 한 줄)
export async function auxOnce(eng, { prompt, system, cwd, addDirs = [], ms }) {
  const r = await eng.once({ prompt, system, cwd, addDirs, ms });
  if (!r.text) {
    const why = String(r.error ?? '답을 받지 못함').slice(0, 200);
    throw Object.assign(new Error(`${ENGINE_LABEL[eng.id] ?? eng.label ?? eng.id}: ${why}`), { status: 502 });
  }
  return r;
}
