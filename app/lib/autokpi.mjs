// 자동 지표: vault/지표/KPI.md에 사람이 정한 목표가 없을 때 상단 바에 띄울 숫자 — 실제로 쌓이는 것만 센다.
//   이번 주(월요일 0시부터, 한국 시간) 와 지난 주 같은 때까지를 나란히 둔다.
//   - 끝낸 일: 완료된 작업 (자동으로 묶은 코덱스 호출 기록은 뺀다)
//   - 일정 처리: 일정비서 카드에서 완료·스킵으로 넘긴 것 (기억/일정비서-완료.json)
//   - 스킬 반영: 배움 → 스킬 결정에서 "만든다"·"고쳐서 만든다"를 고른 것
// 11/24 전까지 KPI.md가 비어 상단 바엔 3주 동안 "목표 지표 정하기" 버튼만 떠 있었다.

const KST = 9 * 3600_000;
const day = (ms) => new Date(ms + KST).toISOString().slice(0, 16);   // 'YYYY-MM-DDTHH:MM' (보관함 시각과 같은 꼴)

// 이번 주 월요일 0시와 지난 주 월요일 0시 (보관함 시각 문자열)
export function weekBounds(now = Date.now()) {
  const local = new Date(now + KST);
  const dow = (local.getUTCDay() + 6) % 7;                       // 월 0 … 일 6
  const monday = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate() - dow) - KST;
  return { thisWeek: day(monday), lastWeek: day(monday - 7 * 86400_000) };
}

export function autoKpi({ tasks = [], decisions = [], doneItems = [], now = Date.now() } = {}) {
  const { thisWeek, lastWeek } = weekBounds(now);
  // 지난 주는 같은 요일·같은 시각까지만 센다 (주 중간에 지난 주 전체와 비교해 줄어 보이지 않게 — 대시보드와 같은 기준)
  const prevTo = day(now - 7 * 86400_000);
  const split = (times) => {
    let cur = 0, prev = 0;
    for (const t of times) {
      const s = String(t ?? '');
      if (!s) continue;
      if (s >= thisWeek) cur++;
      else if (s >= lastWeek && s <= prevTo) prev++;
    }
    return { current: cur, prev };
  };
  const done = tasks.filter((t) => t.status === '완료' && !(t.tags ?? []).includes('코덱스호출')).map((t) => t.updated);
  const schedule = doneItems.map((x) => x.at);
  const skills = decisions.filter((d) => d.kind === '스킬' && d.status === '결정됨' && [1, 2].includes(Number(d.choice))).map((d) => d.created);
  return [
    { name: '이번 주 끝낸 일', unit: '건', ...split(done), auto: true, hint: '완료된 작업 수 (코덱스 호출 묶음 기록 제외)' },
    { name: '일정 처리', unit: '건', ...split(schedule), auto: true, hint: '일정비서 카드에서 완료·스킵으로 넘긴 것' },
    { name: '스킬 반영', unit: '건', ...split(skills), auto: true, hint: '배움 → 스킬 결정에서 만들기로 고른 것' },
  ];
}
