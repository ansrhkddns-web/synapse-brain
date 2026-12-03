import { Icon } from './icons.jsx';
import { liveSessions } from './useSessions.js';

export function StatusBar({ ctx, connected, theme, onTheme }) {
  const { state, graph } = ctx;
  // 돌아가는 중: 상단 알약·데스크와 같은 셈 (바깥 세션 포함 — 편의성 고도화 3.12)
  const live = liveSessions(ctx.sessions).length;
  const queued = state.tasks.filter((t) => t.runtime.phase === '대기열').length;
  return (
    <footer className="statusbar">
      <span className={connected ? 'ok' : 'bad'}>●</span><span><b>SYNAPSE BRAIN</b></span>
      <span>{state.depts.length} depts</span>
      <span>{graph?.nodes.length ?? 0} docs</span>
      <span>{graph?.edges.length ?? 0} links</span>
      <span>{state.tasks.length} tasks</span>
      <span>돌아가는 중 <b>{live}</b>{queued ? ` · 대기열 ${queued}` : ''}</span>
      <span className="grow" />
      <span className={connected ? 'ok' : 'bad'}>● {connected ? 'stream' : 'offline'}</span>
      <span>{location.host}</span>
      <button onClick={onTheme} title="테마 바꾸기">theme <b>{theme === 'dark' ? '그래파이트' : '라이트'}</b> <Icon name={theme === 'dark' ? 'moon' : 'sun'} size={11} /></button>
      <span><kbd>Ctrl K</kbd> 검색</span>
      <span><kbd>Alt A</kbd> 새 답</span>
    </footer>
  );
}
