// 전역 Claude Code 훅 상태·설치·제거 — 이 PC의 모든 Claude Code 세션(데스크톱 앱·터미널)이 사건을 두뇌 서버로 보낸다.
// 설정 파일(~/.claude/settings.json)의 다른 설정은 그대로 두고, hook.mjs를 부르는 항목만 넣고 뺀다.
// 사본(settings.json.brain-bak)은 우리 훅이 없을 때(설치 전 모습)만 만든다. 명령줄: scripts/hooks.mjs, 화면: /api/setup/hooks
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// 답을 돌려줄 수 있는 사건은 기다리고(멈춤·지시), 보기만 하는 사건은 뒤에서(async) 보낸다
export const EVENTS = {
  SessionStart: { wait: true }, UserPromptSubmit: { wait: true }, PreToolUse: { wait: true, matcher: '*' }, Stop: { wait: true },
  PostToolUse: { matcher: '*' }, PostToolUseFailure: { matcher: '*' }, Notification: {}, SessionEnd: {},
};

export class HookError extends Error {
  constructor(message, status = 409) { super(message); this.status = status; }
}

export function createHookSetup({ file = process.env.CLAUDE_SETTINGS ?? path.join(os.homedir(), '.claude', 'settings.json'), hook = path.join(APP, 'scripts', 'hook.mjs') } = {}) {
  const command = `node "${hook}"`;
  const backup = `${file}.brain-bak`;
  // 설치 폴더 이름이 PC마다 달라도 알아보게: 이 hook.mjs 경로, 또는 예전 폴더 이름
  const ours = (h) => typeof h?.command === 'string' && h.command.includes('hook.mjs') && (h.command.includes(hook));

  // 없으면 빈 설정, JSON이 깨졌으면 오류 (깨진 파일을 덮어쓰지 않는다)
  function read() {
    let text;
    try { text = fs.readFileSync(file, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return { j: {}, exists: false }; throw e; }
    try {
      const j = JSON.parse(text.replace(/^﻿/, '') || '{}');
      if (!j || typeof j !== 'object' || Array.isArray(j)) throw new Error('객체가 아님');
      return { j, exists: true };
    } catch { return { error: '설정 파일을 읽지 못함 — 직접 확인이 필요해요', exists: true }; }
  }
  function write(j) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(`${file}.tmp`, `${JSON.stringify(j, null, 2)}\n`);
    fs.renameSync(`${file}.tmp`, file);
  }
  function strip(j) {
    for (const ev of Object.keys(j.hooks ?? {})) {
      if (!Array.isArray(j.hooks[ev])) continue;
      j.hooks[ev] = j.hooks[ev].map((m) => ({ ...m, hooks: (m.hooks ?? []).filter((h) => !ours(h)) })).filter((m) => m.hooks.length);
      if (!j.hooks[ev].length) delete j.hooks[ev];
    }
    if (j.hooks && !Object.keys(j.hooks).length) delete j.hooks;
    return j;
  }
  const eventsOf = (j) => Object.entries(j.hooks ?? {}).filter(([, ms]) => Array.isArray(ms) && ms.some((m) => (m.hooks ?? []).some(ours))).map(([ev]) => ev);

  function status() {
    const r = read();
    const base = { file, command, all: Object.keys(EVENTS).length, backup: fs.existsSync(backup) ? backup : null };
    if (r.error) return { ...base, exists: r.exists, installed: false, events: [], error: r.error };
    const events = eventsOf(r.j);
    return { ...base, exists: r.exists, installed: events.length > 0, events };
  }

  function install() {
    const r = read();
    if (r.error) throw new HookError(r.error);
    // 사본은 설치 전 모습일 때만 (이미 우리 훅이 달린 글을 사본으로 덮지 않는다)
    if (r.exists && !eventsOf(r.j).length) fs.copyFileSync(file, backup);
    const j = strip(r.j);
    j.hooks ??= {};
    for (const [ev, o] of Object.entries(EVENTS)) {
      const h = { type: 'command', command, timeout: 5, ...(o.wait ? {} : { async: true }) };
      (j.hooks[ev] ??= []).push({ ...(o.matcher ? { matcher: o.matcher } : {}), hooks: [h] });
    }
    write(j);
    return status();
  }

  // 사본으로 통째 되돌리지 않는다 — 설치 뒤에 사람이 바꾼 다른 설정을 지키려고
  function remove() {
    const r = read();
    if (r.error) throw new HookError(r.error);
    if (!r.exists) return status();
    write(strip(r.j));
    return status();
  }

  return { file, hook, status, install, remove };
}
