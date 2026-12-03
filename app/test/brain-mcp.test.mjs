// brain-mcp(stdio MCP 서버): 진짜 프로세스로 띄워 MCP 클라이언트로 도구 목록·호출을 확인한다 (두뇌 서버 자리는 작은 가짜 HTTP)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { callBrain } from '../scripts/brain-mcp.mjs';
import { BRAIN_TOOLS } from '../lib/braintools.mjs';

const SCRIPT = path.join(import.meta.dirname, '..', 'scripts', 'brain-mcp.mjs');

async function connect(env) {
  const transport = new StdioClientTransport({ command: process.execPath, args: [SCRIPT], env: { ...env, PATH: process.env.PATH ?? '', SystemRoot: process.env.SystemRoot ?? '' }, stderr: 'pipe' });
  const client = new Client({ name: 'brain-test', version: '1.0.0' });
  await client.connect(transport);
  return client;
}

test('환경변수가 다 있으면 도구 9개 · 부르면 x-brain-run 토큰과 작업 id를 실어 창구로 보낸다', async () => {
  const seen = [];
  const srv = http.createServer((req, res) => {
    let b = '';
    req.on('data', (c) => { b += c; });
    req.on('end', () => {
      seen.push({ url: req.url, token: req.headers['x-brain-run'], origin: req.headers.origin ?? null, body: JSON.parse(b) });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ text: '기록함' }));
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${srv.address().port}`;
  const client = await connect({ BRAIN_URL: url, BRAIN_TASK: 'W-1', BRAIN_TOKEN: 'a'.repeat(48) });
  try {
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map((t) => t.name).sort(), [...BRAIN_TOOLS].sort());
    const r = await client.callTool({ name: 'log_progress', arguments: { text: '한 줄' } });
    assert.equal(r.content[0].text, '기록함');
    assert.equal(seen[0].url, '/api/engine/tool');
    assert.equal(seen[0].token, 'a'.repeat(48));
    assert.equal(seen[0].origin, null);
    assert.deepEqual(seen[0].body, { task: 'W-1', tool: 'log_progress', args: { text: '한 줄' } });
  } finally { await client.close(); srv.close(); }
});

test('환경변수가 없으면 도구 0개로 뜬다', async () => {
  const client = await connect({});
  try {
    const r = await client.listTools().catch(() => ({ tools: [] }));
    assert.equal(r.tools.length, 0);
  } finally { await client.close(); }
});

test('callBrain: 거절은 서버 글을 isError로, 닿지 못하면 한국어 안내', async () => {
  const no = await callBrain({ url: 'http://x', task: 'W-1', token: 't', fetchFn: async () => ({ ok: false, status: 401, json: async () => ({ error: '실행 토큰이 맞지 않거나 이미 끝난 실행' }) }) }, 'log_progress', {});
  assert.equal(no.isError, true);
  assert.match(no.content[0].text, /실행 토큰/);
  const down = await callBrain({ url: 'http://x', task: 'W-1', token: 't', fetchFn: async () => { throw new Error('ECONNREFUSED'); } }, 'log_progress', {});
  assert.equal(down.content[0].text, '두뇌 서버에 닿지 못함 — 잠시 뒤 다시');
});
