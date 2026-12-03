// 전역 훅 설치·제거가 설정 파일의 다른 설정을 건드리지 않는지 (임시 설정 파일만 쓴다)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHookSetup, EVENTS } from '../lib/hooksetup.mjs';

const HOOK = path.join(os.tmpdir(), 'brain-app', 'scripts', 'hook.mjs');
const OTHER = { model: 'x', permissions: { allow: ['Bash(ls)'] }, hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo 다른 훅' }] }] } };

function tempFile(content) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-hooks-'));
  const file = path.join(dir, '.claude', 'settings.json');
  if (content !== undefined) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content, null, 2)); }
  return file;
}
const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));

test('훅 설치: 다른 훅·설정은 그대로 두고 8종을 더한다', () => {
  const file = tempFile(OTHER);
  const hs = createHookSetup({ file, hook: HOOK });
  assert.equal(hs.status().installed, false);
  const s = hs.install();
  assert.equal(s.installed, true);
  assert.equal(s.events.length, Object.keys(EVENTS).length);
  assert.equal(s.all, 8);
  const j = readJson(file);
  assert.equal(j.model, 'x');
  assert.deepEqual(j.permissions, OTHER.permissions);
  assert.ok(j.hooks.Stop.some((m) => m.hooks.some((h) => h.command === 'echo 다른 훅')));
  assert.ok(j.hooks.PostToolUse[0].hooks[0].async);
  assert.equal(j.hooks.PreToolUse[0].matcher, '*');
});

test('훅 제거: 설치 전과 뜻이 같은 JSON으로 돌아간다', () => {
  const file = tempFile(OTHER);
  const hs = createHookSetup({ file, hook: HOOK });
  hs.install();
  const s = hs.remove();
  assert.equal(s.installed, false);
  assert.deepEqual(readJson(file), OTHER);
  // 우리 훅만 있던 파일은 빈 객체로
  const f2 = tempFile({});
  const h2 = createHookSetup({ file: f2, hook: HOOK });
  h2.install();
  h2.remove();
  assert.deepEqual(readJson(f2), {});
});

test('훅: 두 번 설치해도 한 벌, 사본은 첫 설치 때만', () => {
  const file = tempFile(OTHER);
  const hs = createHookSetup({ file, hook: HOOK });
  hs.install();
  const bak = `${file}.brain-bak`;
  assert.deepEqual(readJson(bak), OTHER);
  hs.install();
  const j = readJson(file);
  for (const ev of Object.keys(EVENTS)) assert.equal(j.hooks[ev].filter((m) => m.hooks.some((h) => h.command.includes(HOOK))).length, 1, ev);
  // 두 번째 설치가 사본을 "훅이 달린 글"로 덮지 않는다
  assert.deepEqual(readJson(bak), OTHER);
  assert.equal(hs.status().backup, bak);
});

test('훅: 깨진 설정 파일이면 오류를 알리고 파일을 건드리지 않는다', () => {
  const broken = '{ "model": "x", ';
  const file = tempFile(broken);
  const hs = createHookSetup({ file, hook: HOOK });
  assert.match(hs.status().error, /읽지 못함/);
  assert.throws(() => hs.install(), /읽지 못함/);
  assert.throws(() => hs.remove(), /읽지 못함/);
  assert.equal(fs.readFileSync(file, 'utf8'), broken);
  assert.equal(fs.existsSync(`${file}.brain-bak`), false);
});

test('훅: 설정 파일이 없으면 폴더째 만들어 설치한다', () => {
  const file = tempFile();
  const hs = createHookSetup({ file, hook: HOOK });
  assert.equal(hs.status().exists, false);
  hs.install();
  assert.equal(hs.status().installed, true);
  assert.equal(fs.existsSync(`${file}.brain-bak`), false);
});
