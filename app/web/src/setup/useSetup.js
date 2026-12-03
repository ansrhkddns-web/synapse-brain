// 처음 세팅 상태: 받기 · 늦춰 저장(800ms, 연달아 바뀌면 마지막 것만) · 단계 이동 (설계서 7.1)
import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../api.js';

// 서버와 같은 합치기: 준 칸만 덮고, draft는 한 단계 깊이로 합친다
export function mergeState(a = {}, patch = {}) {
  const out = { ...a, ...patch };
  if (patch.draft) out.draft = { ...(a.draft ?? {}), ...patch.draft };
  return out;
}

export function useSetup() {
  const [status, setStatus] = useState(null);
  const [state, setState] = useState(null);
  const [error, setError] = useState(null);
  const [saveErr, setSaveErr] = useState(null);
  const pending = useRef(null);
  const timer = useRef(null);
  const stateRef = useRef(null);
  stateRef.current = state;

  const reload = useCallback(async () => {
    try {
      const s = await api.setupStatus();
      setStatus(s);
      setState(s.state ?? {});
      setError(null);
      return s;
    } catch (e) { setError(e); return null; }
  }, []);
  useEffect(() => { reload(); }, [reload]);

  const flush = useCallback(async () => {
    clearTimeout(timer.current);
    const p = pending.current;
    if (!p) return;
    pending.current = null;
    try { await api.setupSave(p); setSaveErr(null); } catch (e) { setSaveErr(e.message); }
  }, []);

  // 화면 값을 바로 바꾸고 800ms 뒤 PUT
  const save = useCallback((patch) => {
    setState((s) => mergeState(s, patch));
    pending.current = mergeState(pending.current ?? {}, patch);
    clearTimeout(timer.current);
    timer.current = setTimeout(flush, 800);
  }, [flush]);
  // 단계 이동·저장 버튼은 기다리지 않고 바로 보낸다
  const saveNow = useCallback((patch) => {
    setState((s) => mergeState(s, patch));
    pending.current = mergeState(pending.current ?? {}, patch);
    return flush();
  }, [flush]);
  const go = useCallback((step) => saveNow({ step }), [saveNow]);

  // 닫거나 다른 화면으로 가도 쓰다 만 입력이 남게
  useEffect(() => {
    const out = () => {
      if (!pending.current) return;
      try {
        fetch('/api/setup/state', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(pending.current), keepalive: true });
        pending.current = null;
      } catch { /* 못 보내면 그만 */ }
    };
    window.addEventListener('pagehide', out);
    return () => { window.removeEventListener('pagehide', out); flush(); };
  }, [flush]);

  return { status, state, error, saveErr, reload, save, saveNow, go, flush, setStatus, stateRef };
}
