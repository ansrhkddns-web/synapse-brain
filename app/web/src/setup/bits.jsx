// 처음 세팅 화면의 작은 부품과 규칙 (설계서 7절)
//   StatusRow · Lines(줄 목록 편집) · Confirm · DiffLines · CopyLine · Modal · Foot(아래 줄로 보내기)
//   composeRole / parseRole — 서버 lib/setup.mjs와 같은 규칙 (시험은 서버 쪽 것으로 한다)
import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from '../icons.jsx';

export const STEPS = ['start', 'ai', 'chief', 'depts', 'finish'];
export const STEP_NAMES = { start: '시작', ai: 'AI 연결', chief: '관제실', depts: '부서', finish: '마무리' };
export const NAME_BAD = /[\\/:*?"<>|#[\]]/;   // 서버 store.mjs의 것과 같다
export const COLORS = ['#e06c75', '#be5046', '#e0703a', '#d19a66', '#e5c07b', '#c9a227', '#a3be8c', '#3ab07a', '#56b6c2', '#61afef', '#7c6cf0', '#c678dd'];
// 엔진별 모델 이름 규칙 — 서버 lib/engines/models.mjs의 MODEL_RULES와 같은 내용 (멀티엔진 설계서 4.2, 시험이 원문을 비교한다)
export const MODEL_RULES = {
  claude: { re: /^claude-[a-z0-9.-]{3,60}$/,              hint: 'claude-로 시작하는 영문·숫자·점·빼기 3~60자', placeholder: 'claude-…' },
  codex:  { re: /^(?!claude-)[a-z0-9][a-z0-9._-]{1,60}$/, hint: '영문 소문자·숫자·점·빼기 2~61자 (예: gpt-…)', placeholder: 'gpt-…' },
  agy:    { re: /^(?!claude-(?![a-z0-9.-]*-(?:low|medium|high|xhigh|max)$))[a-z0-9][a-z0-9._:/-]{1,80}$/, hint: '`agy models`에 나오는 이름 그대로',           placeholder: '모델 이름' },
};
export const modelOk = (engine, id) => !!MODEL_RULES[engine]?.re.test(String(id ?? ''));
export const modelHint = (engine) => MODEL_RULES[engine]?.hint ?? '';
export const engineOfModel = (id) => (MODEL_RULES.claude.re.test(id) ? 'claude' : null);   // 옛 문서 판별용
export const MODEL_RE = MODEL_RULES.claude.re;   // 옛 이름 (Claude 규칙)
export const ENGINE_IDS = ['claude', 'codex', 'agy'];   // 이 순서가 추천 순서다
export const ENGINE_LABEL = { claude: 'Claude', codex: 'Codex', agy: 'Antigravity' };
export const FIXED_ORDER = { 비서실: 1, 경영지원실: 90, 자원관리부: 97, 비정규직: 99 };
const ROLE_HEADS = { duties: ['맡는 일', '하는 일'], steps: ['일하는 순서'], rules: ['지킬 것'], report: ['결과 보고'] };

export const emptyRole = () => ({ intro: '', duties: [], steps: [], rules: [], report: '', extra: '' });

// ── 역할 문서 조립·풀기 ─────────────────────────────
const oneLine = (s) => String(s ?? '').replace(/\r?\n/g, ' ').replace(/^\s*(?:[-*]|\d+[.)])\s+/, '').trim();

export function composeRole(name, role = {}) {
  const r = { ...emptyRole(), ...role };
  const out = [`# ${name}`, ''];
  const intro = String(r.intro ?? '').trim();
  if (intro) out.push(intro, '');
  const list = (head, items, numbered) => {
    const xs = (items ?? []).map(oneLine).filter(Boolean);
    if (!xs.length) return;
    out.push(`## ${head}`, '', ...xs.map((x, i) => (numbered ? `${i + 1}. ${x}` : `- ${x}`)), '');
  };
  list('맡는 일', r.duties, false);
  list('일하는 순서', r.steps, true);
  list('지킬 것', r.rules, false);
  const report = String(r.report ?? '').trim();
  if (report) out.push('## 결과 보고', '', report, '');
  const extra = String(r.extra ?? '').trim();
  if (extra) out.push(extra, '');
  return `${out.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd()}\n`;
}

export function parseRole(body) {
  const role = emptyRole();
  let structured = true;
  const lines = String(body ?? '').replace(/\r\n/g, '\n').split('\n');
  // frontmatter가 섞여 오면 떼어 낸다
  let i = 0;
  if (lines[0] === '---') { const end = lines.indexOf('---', 1); if (end > 0) i = end + 1; }
  const intro = [];
  let sec = null;   // { key, head, lines }
  const sections = [];
  let sawTitle = false;
  for (; i < lines.length; i++) {
    const ln = lines[i];
    if (!sec && !sawTitle && /^# /.test(ln)) { sawTitle = true; continue; }
    if (/^## /.test(ln)) {
      sec = { head: ln.slice(3).trim(), raw: [ln], lines: [] };
      sec.key = Object.keys(ROLE_HEADS).find((k) => ROLE_HEADS[k].includes(sec.head)) ?? null;
      sections.push(sec);
      continue;
    }
    if (sec) { sec.raw.push(ln); sec.lines.push(ln); } else intro.push(ln);
  }
  role.intro = intro.join('\n').trim();
  const extra = [];
  for (const s of sections) {
    if (!s.key) { extra.push(s.raw.join('\n').trimEnd()); continue; }
    if (s.key === 'report') { role.report = s.lines.join('\n').trim(); continue; }
    for (const ln of s.lines) {
      if (!ln.trim()) continue;
      const m = ln.match(/^\s*(?:[-*]|\d+[.)])\s+(.*)$/);
      if (m) role[s.key].push(m[1].trim());
      else structured = false;
    }
  }
  role.extra = extra.join('\n\n').trim();
  if (role.extra) structured = false;
  return { role, structured };
}

// ── 아래 줄: 단계마다 자기 버튼을 그린다 (틀의 .su-foot으로 보낸다) ─────
export const FootCtx = createContext(null);
export function Foot({ children }) {
  const el = useContext(FootCtx);
  return el ? createPortal(children, el) : null;
}

// ── 상태 한 줄 ──
const TONE = { done: 'var(--s-done)', wait: 'var(--s-wait)', err: 'var(--s-err)', work: 'var(--s-work)', off: 'var(--s-off)' };
export function StatusRow({ tone = 'off', name, value, hint, children }) {
  return (
    <div className="su-row">
      <div className="su-row-main">
        <span className="dot" style={{ '--c': TONE[tone] ?? TONE.off }} />
        <span className="su-row-name">{name}</span>
        {value != null && value !== '' && <span className="su-row-val mono">{value}</span>}
        <span className="grow" />
        {children}
      </div>
      {hint && <div className="su-hint">{hint}</div>}
    </div>
  );
}

// ── 줄 목록 편집: 줄마다 입력 + ▲▼ + x, 맨 아래 「+ 줄 더하기」 ──
export function Lines({ value = [], onChange, placeholder = '', numbered = false, max = 160, mono = false, add = '+ 줄 더하기', extra = null }) {
  const set = (i, v) => onChange(value.map((x, j) => (j === i ? v : x)));
  const move = (i, d) => { const j = i + d; if (j < 0 || j >= value.length) return; const n = [...value]; [n[i], n[j]] = [n[j], n[i]]; onChange(n); };
  return (
    <div className="su-lines">
      {value.map((v, i) => (
        <div className="su-line" key={i}>
          <span className="su-line-n mono">{numbered ? `${i + 1}.` : '–'}</span>
          <input className={`su-input ${mono ? 'mono' : ''}`} value={v} maxLength={max} placeholder={placeholder} onChange={(e) => set(i, e.target.value)} />
          <button className="iconbtn sm" title="위로" aria-label="위로" disabled={i === 0} onClick={() => move(i, -1)}>▲</button>
          <button className="iconbtn sm" title="아래로" aria-label="아래로" disabled={i === value.length - 1} onClick={() => move(i, 1)}>▼</button>
          <button className="iconbtn sm" title="이 줄 지우기" aria-label="이 줄 지우기" onClick={() => onChange(value.filter((_, j) => j !== i))}><Icon name="x" size={12} /></button>
        </div>
      ))}
      <div className="su-line-add">
        <button className="linkbtn" onClick={() => onChange([...value, ''])}>{add}</button>
        {extra}
      </div>
    </div>
  );
}

// ── 창 (Esc·바깥 누르기로 닫힘) ──
export function Modal({ title, onClose, children, foot, wide = false }) {
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape' && !e.isComposing) { e.stopPropagation(); onClose(); } };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);
  return (
    <div className="scrim su-scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`su-modal ${wide ? 'wide' : ''}`} role="dialog" aria-modal="true" aria-label={title}>
        <div className="su-modal-head"><b>{title}</b><button className="iconbtn" onClick={onClose} aria-label="닫기"><Icon name="x" /></button></div>
        <div className="su-modal-body">{children}</div>
        {foot && <div className="su-modal-foot">{foot}</div>}
      </div>
    </div>
  );
}

export function Confirm({ title, body, ok = '확인', cancel = '취소', danger = false, onOk, onCancel }) {
  const [busy, setBusy] = useState(false);
  const run = async () => { setBusy(true); try { await onOk(); } finally { setBusy(false); } };
  return (
    <Modal title={title} onClose={onCancel} foot={<>
      <span className="grow" />
      <button className="btn" onClick={onCancel}>{cancel}</button>
      <button className={`btn ${danger ? 'danger' : 'primary'}`} onClick={run} disabled={busy} autoFocus>{ok}</button>
    </>}>
      <div className="su-confirm">{body}</div>
    </Modal>
  );
}

// ── 바뀐 줄: + 줄은 초록 띠, − 줄은 줄긋기 ──
export function DiffLines({ lines = [] }) {
  if (!lines.length) return <div className="su-diff empty">바뀌는 줄이 없어요.</div>;
  return (
    <div className="su-diff mono">
      {lines.map((l, i) => (
        <div key={i} className={`su-dl ${l.op === '+' ? 'add' : l.op === '-' || l.op === '−' ? 'del' : ''}`}>
          <span className="su-dl-op">{l.op === ' ' ? '' : l.op === '-' ? '−' : l.op}</span>
          <span className="su-dl-t">{l.text || ' '}</span>
        </div>
      ))}
    </div>
  );
}

// ── 명령 한 줄 + 복사 ──
export function CopyLine({ text }) {
  const [done, setDone] = useState(false);
  const t = useRef(null);
  useEffect(() => () => clearTimeout(t.current), []);
  const copy = async () => {
    try { await navigator.clipboard.writeText(text); setDone(true); clearTimeout(t.current); t.current = setTimeout(() => setDone(false), 1500); } catch { /* 복사를 못 하면 눈으로 */ }
  };
  return (
    <div className="su-copy">
      <code className="mono">{text}</code>
      <button className="btn sm" onClick={copy}>{done ? '복사됨' : '복사'}</button>
    </div>
  );
}

// 접고 펴는 줄 (「… ▸」 / 「… ▾」)
export function Fold({ label, open, onToggle }) {
  return <button className="linkbtn su-fold" onClick={onToggle} aria-expanded={open}>{label} {open ? '▾' : '▸'}</button>;
}

// 설치 폴더 — 그 안(부서작업 등)은 어디에 설치했든 괜찮다 (서버 dirProblem의 allowUnder와 같은 규칙)
let installDir = '';
export const setInstallDir = (p) => { installDir = String(p ?? '').replace(/\\+$/, '').toLowerCase(); };
const insideInstall = (s) => !!installDir && (s.toLowerCase() === installDir || s.toLowerCase().startsWith(`${installDir}\\`));

// 부서가 일할 폴더로 못 쓰는 곳 (설계서 6.2의 5 — 서버가 다시 본다)
export function blockedDir(p) {
  const s = String(p ?? '').trim();
  if (!s) return null;
  if (/^\\\\/.test(s)) return '네트워크 경로는 쓸 수 없어요';
  if (!/^[A-Za-z]:\\/.test(s)) return '드라이브부터 시작하는 전체 경로(예: D:\\Work)를 적어 주세요';
  if (/(^|\\)\.\.(\\|$)/.test(s) || /[<>"|?*]/.test(s.slice(2))) return '경로에 쓸 수 없는 글자가 있어요';
  if (insideInstall(s.replace(/\\+$/, ''))) return null;
  if (/^[A-Za-z]:\\?$/.test(s)) return '부서가 일할 폴더로 쓸 수 없는 곳이에요';
  if (/^[A-Za-z]:\\(Windows|Program Files|Program Files \(x86\)|ProgramData)(\\|$)/i.test(s)) return '부서가 일할 폴더로 쓸 수 없는 곳이에요';
  if (/\\(AppData|\.claude|\.codex)(\\|$)/i.test(s)) return '부서가 일할 폴더로 쓸 수 없는 곳이에요';
  return null;
}

export const errText = (e) => (e?.status === 409 ? '문서가 그 사이 바뀌었어요. 계획을 다시 확인해 주세요.' : e?.message ?? String(e));
