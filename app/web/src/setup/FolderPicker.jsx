// 폴더 고르기 창 (설계서 7.6) — 브라우저의 파일 고르기는 절대 경로를 주지 않아 서버에 폴더 이름만 묻는다
import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api.js';
import { Icon } from '../icons.jsx';
import { Modal, NAME_BAD, blockedDir } from './bits.jsx';

// 'C:\Work\X' → [['C:', 'C:\'], ['Work', 'C:\Work'], ['X', 'C:\Work\X']]
function crumbs(p) {
  const parts = String(p ?? '').split('\\').filter(Boolean);
  return parts.map((name, i) => [name, i === 0 ? `${name}\\` : parts.slice(0, i + 1).join('\\')]);
}
const driveOf = (d) => (typeof d === 'string' ? { name: d.replace(/\\$/, ''), path: d.endsWith('\\') ? d : `${d}\\` } : { name: d.name ?? d.path, path: d.path });

export function FolderPicker({ start = '', onPick, onClose, title = '작업 폴더 고르기', shortcuts = [], check = blockedDir }) {
  const [cur, setCur] = useState(null);     // { path, parent, dirs, hint }
  const [drives, setDrives] = useState([]);
  const [sel, setSel] = useState(null);     // 고른 폴더 경로
  const [err, setErr] = useState(null);
  const [mk, setMk] = useState(null);       // 새 폴더 이름 (null = 닫힘)
  const [mkErr, setMkErr] = useState(null);
  const listRef = useRef(null);

  const load = async (p) => {
    setErr(null);
    try {
      const r = await api.setupDirs(p ?? '');
      if (r.drives) setDrives(r.drives.map(driveOf));
      setCur(r);
      setSel(r.path || null);
      return r;
    } catch (e) { setErr(e.message); return null; }
  };
  useEffect(() => {
    (async () => {
      const root = await api.setupDirs('').catch(() => null);
      if (root?.drives) setDrives(root.drives.map(driveOf));
      const r = start ? await load(start) : null;
      if (!r) { if (root) { setCur(root); setSel(null); } else await load(''); }
    })();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const dirs = cur?.dirs ?? [];
  const idx = dirs.findIndex((d) => d.path === sel);
  const onKey = (e) => {
    if (!dirs.length) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); setSel(dirs[Math.min(dirs.length - 1, idx + 1)].path); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setSel(dirs[Math.max(0, idx - 1)].path); }
    else if (e.key === 'Enter' && idx >= 0) { e.preventDefault(); load(dirs[idx].path); }
    else if (e.key === 'Backspace' && cur?.parent) { e.preventDefault(); load(cur.parent); }
  };
  useEffect(() => { listRef.current?.querySelector('.on')?.scrollIntoView?.({ block: 'nearest' }); }, [sel]);

  const target = sel || cur?.path || '';
  const why = target ? check(target) : '폴더를 골라 주세요';
  const make = async () => {
    const name = (mk ?? '').trim();
    if (!name) { setMk(null); return; }
    if (NAME_BAD.test(name) || name.length > 60) { setMkErr('폴더 이름에 쓸 수 없는 글자가 있어요'); return; }
    try {
      const { path } = await api.setupMkdir(cur.path, name);
      setMk(null); setMkErr(null);
      await load(cur.path);
      setSel(path);
    } catch (e) { setMkErr(e.message); }
  };
  const cs = useMemo(() => crumbs(cur?.path), [cur?.path]);

  return (
    <Modal title={title} onClose={onClose} wide foot={<>
      {mk == null
        ? <button className="btn sm" onClick={() => setMk('')} disabled={!cur?.path}><Icon name="plus" size={12} />새 폴더</button>
        : <span className="su-inline">
            <input className="su-input" autoFocus value={mk} placeholder="새 폴더 이름" maxLength={60}
              onChange={(e) => { setMk(e.target.value); setMkErr(null); }}
              onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter' && !e.nativeEvent.isComposing) make(); if (e.key === 'Escape') setMk(null); }} />
            <button className="btn sm" onClick={make}>만들기</button>
          </span>}
      <span className="su-fp-sel mono" title={target}>{target || '—'}</span>
      <span className="grow" />
      <button className="btn" onClick={onClose}>취소</button>
      <button className="btn primary" disabled={!!why} title={why ?? ''} onClick={() => onPick(target)}>이 폴더로</button>
    </>}>
      <div className="su-fp">
        <div className="su-fp-path">
          <button className="btn sm" disabled={!cur?.parent && !cur?.path} onClick={() => load(cur?.parent ?? '')}><Icon name="back" size={12} />위로</button>
          <div className="su-crumbs mono">
            <button className="linkbtn" onClick={() => load('')}>내 PC</button>
            {cs.map(([name, p]) => <span key={p}><span className="faint"> \ </span><button className="linkbtn" onClick={() => load(p)}>{name}</button></span>)}
          </div>
        </div>
        <div className="su-fp-main">
          <div className="su-fp-side">
            {shortcuts.filter((s) => s.path).map((s) => (
              <button key={s.label} className="su-fp-item" onClick={() => load(s.path)} title={s.path}><Icon name="target" size={13} />{s.label}</button>
            ))}
            {shortcuts.length > 0 && <span className="su-fp-sep" />}
            {drives.map((d) => (
              <button key={d.path} className={`su-fp-item ${cur?.path === d.path ? 'on' : ''}`} onClick={() => load(d.path)}><Icon name="folder" size={13} />{d.name}</button>
            ))}
          </div>
          <div className="su-fp-list" ref={listRef} tabIndex={0} onKeyDown={onKey} role="listbox" aria-label="폴더 목록">
            {err && <div className="su-warn err">{err}</div>}
            {cur?.hint && <div className="su-hint">{cur.hint}</div>}
            {!cur && !err && <div className="su-hint">불러오는 중…</div>}
            {cur && !cur.path && !dirs.length && drives.map((d) => (
              <button key={d.path} className="su-fp-row" onDoubleClick={() => load(d.path)} onClick={() => load(d.path)}><Icon name="folder" size={13} />{d.name}</button>
            ))}
            {cur?.path && !dirs.length && !cur.hint && <div className="su-hint">안에 폴더가 없어요.</div>}
            {dirs.map((d) => (
              <button key={d.path} role="option" aria-selected={sel === d.path} className={`su-fp-row ${sel === d.path ? 'on' : ''}`}
                onClick={() => setSel(d.path)} onDoubleClick={() => load(d.path)}>
                <Icon name="folder" size={13} /><span>{d.name}</span>
              </button>
            ))}
          </div>
        </div>
        {target && why && <div className="su-hint su-fp-why">{why}</div>}
        {mkErr && <div className="su-warn">{mkErr}</div>}
      </div>
    </Modal>
  );
}
