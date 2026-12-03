#!/usr/bin/env node
// brain-mcp — Codex·Antigravity 실행이 띄우는 stdio MCP 서버. 두뇌 도구 9개를 내놓고, 부르면 두뇌 서버의 POST /api/engine/tool로 넘긴다.
//   환경변수: BRAIN_URL(http://127.0.0.1:<포트>) · BRAIN_TASK(작업 id) · BRAIN_TOKEN(실행 토큰). 하나라도 없으면 도구 0개로 뜬다.
//   표준 출력은 MCP 전용이라 안내는 표준 오류에만 쓴다.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { brainToolSpecs } from '../lib/braintools.mjs';

const { BRAIN_URL: url, BRAIN_TASK: task, BRAIN_TOKEN: token } = process.env;
const CALL_MS = Number(process.env.BRAIN_MCP_CALL_MS) || 30_000;
const say = (t) => ({ content: [{ type: 'text', text: t }] });
const fail = (t) => ({ content: [{ type: 'text', text: t }], isError: true });

export async function callBrain({ url: u = url, task: tk = task, token: tok = token, fetchFn = fetch, ms = CALL_MS } = {}, name, args) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), ms);
  try {
    const r = await fetchFn(`${u}/api/engine/tool`, {
      method: 'POST', signal: ac.signal,
      headers: { 'content-type': 'application/json', 'x-brain-run': tok },
      body: JSON.stringify({ task: tk, tool: name, args: args ?? {} }),
    });
    let j = null;
    try { j = await r.json(); } catch { j = null; }
    if (!r.ok) return fail(j?.error ?? `두뇌 서버가 거절함 (${r.status})`);
    return say(String(j?.text ?? ''));
  } catch {
    return fail('두뇌 서버에 닿지 못함 — 잠시 뒤 다시');
  } finally { clearTimeout(timer); }
}

export function buildServer(env = { url, task, token }, deps = {}) {
  const server = new McpServer({ name: 'brain', version: '1.0.0' });
  const ready = !!(env.url && env.task && env.token);
  if (ready) {
    for (const s of brainToolSpecs()) server.tool(s.name, s.description, s.shape, async (a) => callBrain({ ...env, ...deps }, s.name, a));
  }
  return { server, ready };
}

const isMain = process.argv[1] && import.meta.filename && process.argv[1].replace(/\\/g, '/').toLowerCase() === import.meta.filename.replace(/\\/g, '/').toLowerCase();
if (isMain) {
  const { server, ready } = buildServer();
  if (!ready) process.stderr.write('brain-mcp: BRAIN_URL·BRAIN_TASK·BRAIN_TOKEN이 없어 도구 없이 뜸\n');
  await server.connect(new StdioServerTransport());
}
