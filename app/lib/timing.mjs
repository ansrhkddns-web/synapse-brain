// 서버 안의 무거운 일 기록: 0.5초 넘게 걸린 동기 작업을 최근 것만 들고 있다가 멈춤 기록(logs/stall.log)에 함께 적는다.
//   timed(이름, fn) — fn은 동기 함수만 (Promise는 재지 않는다)
const SLOW_MS = 500;
const recent = [];

export function timed(label, fn) {
  const t0 = Date.now();
  try { return fn(); } finally {
    const ms = Date.now() - t0;
    if (ms >= SLOW_MS) {
      recent.push({ label, ms, at: Date.now() });
      if (recent.length > 30) recent.shift();
    }
  }
}

// since(ms 시각) 뒤에 끝난 무거운 일 → "토큰 집계 3.2초, 활동 집계 0.6초"
export function slowSince(since) {
  return recent.filter((x) => x.at >= since).map((x) => `${x.label} ${(x.ms / 1000).toFixed(1)}초`).join(', ');
}
