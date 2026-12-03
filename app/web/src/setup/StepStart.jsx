// 1단계 시작: 인사 · 준비물 점검 · 이 순서로 합니다 (설계서 7.3)
import { useState } from 'react';
import { SynapseField } from '../SynapseField.jsx';
import { Foot, Fold, StatusRow } from './bits.jsx';

const ORDER = [
  ['AI 연결', 'Claude 로그인과 기록 연결'],
  ['관제실', '호칭·하는 일·작업 폴더'],
  ['부서', '하는 일에 맞는 부서와 역할'],
  ['마무리', '요약과 첫 작업'],
];

export function StepStart({ w }) {
  const { status } = w;
  const again = status.mode === 'existing' || status.mode === 'done';
  const rows = status.preflight ?? [];
  const [openErr, setOpenErr] = useState(false);
  return (
    <div className="su-start">
      <SynapseField depts={[]} sessions={[]} />
      <div className="su-start-in">
        <h1 className="su-h1">{again ? '세팅을 다시 봅니다. 바꾼 것만 저장돼요.' : '이 PC의 관제실을 꾸립니다.'}</h1>
        <p className="su-sub">다섯 단계, 10분쯤 걸려요. 어느 단계든 건너뛰고 나중에 다시 할 수 있어요.</p>

        <section className="su-card">
          <h2 className="su-h2">준비물</h2>
          {rows.length === 0 && <div className="su-hint">서버가 준비물 점검 결과를 주지 않았어요.</div>}
          {rows.map((r) => {
            const lines = r.key === 'vault' && !r.ok ? String(r.hint ?? '').split('\n').filter(Boolean) : null;
            return (
              <StatusRow key={r.key} tone={r.ok ? 'done' : 'wait'} name={r.label} value={r.value}
                hint={r.ok ? null : lines ? (
                  <>
                    <Fold label={`오류 ${lines.length}줄 보기`} open={openErr} onToggle={() => setOpenErr((v) => !v)} />
                    {openErr && <pre className="su-pre mono">{lines.join('\n')}</pre>}
                  </>
                ) : r.hint}>
                <span className={`su-tag ${r.ok ? 'ok' : 'wait'}`}>{r.ok ? '됨' : '확인 필요'}</span>
              </StatusRow>
            );
          })}
        </section>

        <section className="su-card">
          <h2 className="su-h2">이 순서로 합니다</h2>
          {ORDER.map(([a, b], i) => (
            <div className="su-order" key={a}><span className="mono faint">{i + 2}</span><b>{a}</b><span className="muted">— {b}</span></div>
          ))}
        </section>
      </div>
      <Foot>
        {w.firstFlow && <button className="linkbtn" onClick={w.later}>나중에 하기</button>}
        <span className="grow" />
        <button className="btn primary" onClick={() => w.next('start')}>시작하기</button>
      </Foot>
    </div>
  );
}
