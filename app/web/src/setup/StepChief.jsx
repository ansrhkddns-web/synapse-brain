// 3단계 관제실: 호칭·하는 일·작업 루트·쓰는 말·말투 → vault/CLAUDE.md · vault/비서실장.md (설계서 7.4)
//   왼쪽 입력, 오른쪽 문서에 들어갈 줄 미리보기(600ms 뒤 dry 계획). 저장은 마지막 계획의 지문으로
import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api.js';
import { DiffLines, Foot, blockedDir } from './bits.jsx';
import { FolderPicker } from './FolderPicker.jsx';

const LANGS = ['한국어', 'English'];
const TONES = ['존댓말·짧게', '존댓말·자세히', '반말·짧게'];
const DEFAULT = { callName: '', about: '', language: '한국어', tone: '존댓말·짧게' };

function Choice({ value, options, onChange, label }) {
  const custom = !options.includes(value);
  const [on, setOn] = useState(custom);
  return (
    <div className="su-choice">
      <div className="seg sm" role="radiogroup" aria-label={label}>
        {options.map((o) => <button key={o} className={!on && value === o ? 'on' : ''} onClick={() => { setOn(false); onChange(o); }}>{o}</button>)}
        <button className={on ? 'on' : ''} onClick={() => { setOn(true); if (!custom) onChange(''); }}>직접 입력</button>
      </div>
      {on && <input className="su-input" value={value} maxLength={30} autoFocus placeholder="직접 적기" onChange={(e) => onChange(e.target.value)} />}
    </div>
  );
}

export function StepChief({ w }) {
  const draft = w.state.draft?.chief ?? {};
  const first = useRef({ ...DEFAULT, ...draft, workRoot: draft.workRoot ?? w.state.workRoot ?? w.paths.workRoot ?? '' });
  const [v, setV] = useState(first.current);
  const [plan, setPlan] = useState(null);
  const [planErr, setPlanErr] = useState(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);
  const [picker, setPicker] = useState(false);
  const seq = useRef(0);

  const profile = useMemo(() => ({ callName: v.callName.trim(), about: v.about.trim(), language: v.language.trim() || '한국어', tone: v.tone.trim() || '존댓말·짧게' }), [v]);
  const rootBad = blockedDir(v.workRoot);
  const set = (k, val) => {
    const n = { ...v, [k]: val };
    setV(n);
    w.save({ draft: { chief: n } });
  };

  const getPlan = async () => {
    const my = ++seq.current;
    if (rootBad) { setPlan(null); setPlanErr(null); return null; }
    try {
      const p = await api.setupChief({ profile, workRoot: v.workRoot.trim(), dry: true });
      if (my === seq.current) { setPlan(p); setPlanErr(null); }
      return p;
    } catch (e) { if (my === seq.current) { setPlan(null); setPlanErr(e.message); } return null; }
  };
  useEffect(() => { const t = setTimeout(getPlan, 600); return () => clearTimeout(t); }, [profile, v.workRoot]); // eslint-disable-line react-hooks/exhaustive-deps

  const same = JSON.stringify({ ...v }) === JSON.stringify(first.current);
  const changed = plan ? plan.files?.some((f) => f.before !== f.after) : !same;
  const needSave = changed && !(same && w.state.done?.chief);

  const saveAndNext = async () => {
    if (!needSave) { w.next('chief'); return; }
    setBusy(true); setMsg(null);
    try {
      const p = plan ?? await getPlan();
      if (!p) throw new Error(planErr ?? '계획을 받지 못했어요');
      await api.setupChief({ profile, workRoot: v.workRoot.trim(), hash: p.hash });
      await w.next('chief');
    } catch (e) {
      if (e.status === 409) { await getPlan(); setMsg('문서가 그 사이 바뀌었어요. 다시 확인해 주세요.'); } else setMsg(e.message);
    } finally { setBusy(false); }
  };

  return (
    <div>
      <h1 className="su-h1">관제실</h1>
      <p className="su-sub">관제실(비서실장)과 모든 부서 세션이 알아야 할 것을 적습니다. 호칭·말투는 전 부서에 적용돼요.</p>
      <div className="su-pair">
        <div className="su-card">
          <label className="su-field"><span>뭐라고 부를까요 (호칭)</span>
            <input className="su-input" value={v.callName} maxLength={60} placeholder="비우면 「사용자」" onChange={(e) => set('callName', e.target.value)} />
          </label>
          <label className="su-field"><span>하는 일 소개 <span className="faint">· 2~5줄, 600자까지</span></span>
            <textarea className="su-input su-area" value={v.about} maxLength={600} placeholder="예: 유튜브 요리 채널을 혼자 운영해요. 주 2회 영상을 올리고 협찬 메일과 정산도 직접 합니다." onChange={(e) => set('about', e.target.value)} />
          </label>
          <div className="su-field"><span>작업 루트 폴더</span>
            <div className="su-inline">
              <input className="su-input mono grow" value={v.workRoot} onChange={(e) => set('workRoot', e.target.value)} spellCheck={false} />
              <button className="btn sm" onClick={() => setPicker(true)}>폴더 고르기</button>
            </div>
            {rootBad && v.workRoot && <div className="su-hint err">{rootBad}</div>}
            <div className="su-hint">내 프로젝트 폴더들이 모여 있는 곳이에요. 부서가 일할 폴더를 고를 때 여기서부터 보여 줍니다. 새로 만드는 결과물은 설치 폴더의 <code className="mono">부서작업\&lt;부서&gt;\</code>에 쌓입니다.</div>
          </div>
          <div className="su-field"><span>쓰는 말</span><Choice label="쓰는 말" value={v.language} options={LANGS} onChange={(x) => set('language', x)} /></div>
          <div className="su-field"><span>말투</span><Choice label="말투" value={v.tone} options={TONES} onChange={(x) => set('tone', x)} /></div>
        </div>
        <div className="su-card su-preview">
          <h2 className="su-h2">문서에 이렇게 들어가요 <span className="muted mono">— vault/CLAUDE.md · vault/비서실장.md</span></h2>
          {planErr && <div className="su-warn err">{planErr}</div>}
          {!plan && !planErr && <div className="su-hint">{rootBad ? '작업 루트를 고치면 미리보기가 떠요.' : '미리보기를 만드는 중…'}</div>}
          {plan?.files?.map((f) => (
            <div key={f.rel} className="su-pv-file">
              <div className="su-pv-rel mono">{f.rel}</div>
              <DiffLines lines={f.lines ?? []} />
            </div>
          ))}
          {plan?.warnings?.map((x, i) => <div key={i} className="su-warn">{x}</div>)}
        </div>
      </div>
      {msg && <div className="su-warn">{msg}</div>}

      {picker && <FolderPicker start={v.workRoot} title="작업 루트 고르기"
        shortcuts={[{ label: '설치 폴더 위', path: w.paths.workRoot }, { label: '설치 폴더', path: w.paths.brain }]}
        onClose={() => setPicker(false)} onPick={(p) => { set('workRoot', p); setPicker(false); }} />}

      <Foot>
        <button className="btn ghost" onClick={w.back}>← 뒤로</button>
        <span className="grow" />
        <button className="btn" onClick={() => w.next('chief', { skip: true })}>이 단계 건너뛰기</button>
        <button className="btn primary" disabled={busy || (needSave && (!!rootBad || !plan))} onClick={saveAndNext}>
          {busy ? '저장하는 중…' : needSave ? '저장하고 다음 →' : '다음: 부서 →'}
        </button>
      </Foot>
    </div>
  );
}
