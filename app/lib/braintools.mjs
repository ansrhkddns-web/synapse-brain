// 두뇌 도구 9개: 이름·설명·zod 모양·실행 함수 한 곳.
//   Claude 세션은 runner.mjs가 SDK MCP(tool())로 묶고, Codex·agy 세션은 scripts/brain-mcp.mjs(stdio MCP)가
//   같은 이름·설명·모양으로 내보낸 뒤 서버 창구(/api/engine/tool)로 넘겨 여기 run()을 부른다.
//   이름·설명·모양·돌려주는 글은 runner.mjs에 있던 것과 한 글자도 다르지 않다 (test/braintools.test.mjs 스냅숏).
import { z } from 'zod';
import { resultText } from './store.mjs';
import { addLesson, KINDS as LEARN_KINDS } from './learn.mjs';

export const BRAIN_TOOLS = ['log_progress', 'request_decision', 'submit_result', 'create_task', 'write_report', 'rename_task', 'save_unit', 'save_process', 'note_learning'];
// 하위 항목·공정을 아무 부서에나 만들고 고칠 수 있는 부서 (비서실장). 다른 부서는 자기 부서 것만
export const MANAGER_DEPT = '비서실';

// 도구 설명과 모양만 (store 없이 부를 수 있다 — brain-mcp가 쓴다). 순서는 예전 brainServer 순서 그대로
export function brainToolSpecs() {
  return [
    { name: 'log_progress', description: '작업의 진행 로그에 한 줄을 남긴다. 의미 있는 단계마다 부른다.',
      shape: { text: z.string().describe('한 줄 요약') } },

    { name: 'request_decision',
      description: '사람이 골라야 진행할 수 있을 때 선택지를 올린다. 부른 뒤에는 바로 턴을 끝내고 기다린다. 사람이 고르면 이 세션으로 답이 온다.',
      shape: {
        title: z.string().describe('무엇을 고르는지 한 줄'),
        options: z.array(z.string()).min(2).max(4).describe('짧은 선택지 2~4개'),
        recommended: z.number().int().optional().describe('추천 번호(1부터)'),
        background: z.string().describe('왜 결정이 필요한지, 선택지별 근거'),
      } },

    { name: 'note_learning',
      description: '일하다 새로 알게 된 것을 "배움"으로 한 줄 남긴다 — 다음에 같은 일을 할 때 그대로 쓸 방법·주의점(오류와 해결)·사람 선호·도구 사용법. 쌓이면 스킬관리부가 스킬로 만든다. 뻔한 상식·한 번뿐인 사실은 남기지 않는다.',
      shape: {
        kind: z.enum(LEARN_KINDS).describe('방법(절차·요령) · 주의(함정과 해결) · 선호(사람이 원하는 기준) · 도구(명령·경로 사용법)'),
        text: z.string().describe('한 줄(120자 안쪽), 바로 따라 할 수 있게. 경로·명령은 그대로'),
        skill: z.string().optional().describe('들어가야 할 기존 스킬 이름(알면)'),
      } },

    { name: 'submit_result', description: '일을 끝냈을 때 결과를 적고 검수로 넘긴다. 끝낼 때 꼭 한 번 부른다.',
      shape: {
        summary: z.string().describe('무엇을 했는지와 확인할 점. 결과 칸 안이라 머리말은 ### 이하만 (## 를 쓰면 한 단계씩 내려 적힌다). 결과물 경로는 summary가 아니라 paths에'),
        paths: z.array(z.string()).optional().describe('결과물 절대 경로 — 결과 끝 "### 결과물"에 묶여 적힌다'),
        reports: z.array(z.string()).optional().describe('write_report로 만든 보고서 ID'),
      } },

    { name: 'create_task', description: '다른 부서에 일을 맡긴다. 새 작업이 만들어지고 바로 시작된다.',
      shape: {
        dept: z.string().describe('부서 이름'),
        title: z.string().describe('한 줄 제목'),
        instruction: z.string().describe('그 부서에 줄 지시 전문'),
      } },

    { name: 'rename_task', description: '지금 작업의 이름(title)을 바꾼다. 사용자가 이름을 바꿔 달라고 했을 때, 그리고 지금 이름이 지시 첫머리를 자른 임시 이름일 때(시작하며 한 번) 쓴다. 다른 작업 이름은 못 바꾼다.',
      shape: {
        title: z.string().describe('새 이름 (한 줄, 60자까지)'),
        why: z.string().optional().describe('바꾸는 까닭 (예: 2026-11-01 주인말 요청)'),
      } },

    { name: 'write_report', description: '조사 결과를 보고서 파일로 남긴다. 만든 ID를 submit_result의 reports에 넣는다.',
      shape: {
        title: z.string(),
        conclusions: z.array(z.string()).describe('결론 3줄'),
        body: z.string().describe('본문 마크다운'),
        sources: z.array(z.string()).optional().describe('출처 URL'),
      } },

    // 하위 항목·공정 관리 — 형식 검사에 걸리면 저장하지 않고 오류를 돌려준다
    { name: 'save_unit',
      description: '부서의 하위 항목(팀·시리즈·채널·작업 묶음)을 만들거나 고친다. 같은 이름이 있으면 준 칸만 바꾼다(null이면 그 칸을 지움). 비서실은 모든 부서, 다른 부서는 자기 부서만.',
      shape: {
        dept: z.string().describe('부서 이름'),
        name: z.string().describe('하위 항목 이름 (파일 이름이 된다)'),
        summary: z.string().nullable().optional().describe('한 줄 설명'),
        workdir: z.string().nullable().optional().describe('작업 폴더 절대 경로 — 다른 하위 항목과 겹치지 않게'),
        match: z.array(z.string()).nullable().optional().describe('이 자리 일로 볼 경로 조각 목록 (PC 작업 추적)'),
        commands: z.record(z.string(), z.string()).nullable().optional().describe('화면 버튼으로 돌릴 명령: 이름 → PowerShell 명령 (예: {"현황": "& \"D:\\…\\run.ps1\" status"})'),
        order: z.number().int().nullable().optional(),
        body: z.string().optional().describe('본문 마크다운 전체 (하는 일·명령·지킬 것). 주면 본문을 바꾼다'),
      } },

    { name: 'save_process',
      description: '하위 항목의 작업 공정(단계 목록과 단계별 실행 정의)을 만들거나 고친다. steps.<단계> = {do: 세션 지시 | cmd: 명령, gate: 승인 필요, group: 렌더|LLM|업로드, check: 끝났다는 표시 경로}. 비서실은 모든 부서, 다른 부서는 자기 부서만.',
      shape: {
        dept: z.string(),
        name: z.string().describe('공정 이름 (파일 이름, 예: 영화리뷰-제작)'),
        unit: z.string().nullable().optional().describe('하위 항목 이름'),
        title: z.string().optional(),
        summary: z.string().nullable().optional(),
        stages: z.array(z.string()).optional().describe('단계 이름 목록 (순서대로)'),
        stage: z.string().nullable().optional().describe('지금 단계'),
        item: z.string().nullable().optional().describe('지금 작업물'),
        slug: z.string().nullable().optional().describe('작업물 폴더 이름 ({slug} 자리)'),
        workdir: z.string().nullable().optional(),
        status: z.enum(['가동', '정지']).optional(),
        auto: z.boolean().nullable().optional(),
        steps: z.record(z.string(), z.object({
          do: z.string().optional(), cmd: z.string().optional(), gate: z.boolean().optional(), group: z.string().optional(),
          check: z.union([z.string(), z.array(z.string())]).optional(),
        })).nullable().optional(),
        body: z.string().optional().describe('본문 마크다운 전체 (단계 표·작업 환경). 주면 본문을 바꾼다'),
      } },
  ];
}

// 실행 함수: run(taskId, args) → 돌려줄 글. start(id)는 create_task가 새 작업을 바로 돌릴 때 부른다
export function brainTools({ store, emit = () => {}, start = () => {} }) {
  const runs = {
    async log_progress(id, { text: t }) { await store.appendLog(id, t); emit('task', { id }); return '기록함'; },

    async request_decision(id, a) {
      const did = await store.createDecision({ task: id, ...a });
      emit('decision', { id: did, task: id });
      return `결정 ${did}를 올렸다. 이제 턴을 끝내고 답을 기다린다.`;
    },

    async note_learning(id, { kind, text: t, skill }) {
      const { data } = store.readTask(id);
      try {
        const lid = addLesson(store.root, { kind, text: t, skill, by: '세션', dept: data.dept, unit: data.unit, task: id });
        await store.appendLog(id, `배움 남김 ${lid}: ${String(t).slice(0, 60)}`);
        emit('task', { id });
        return `배움 ${lid}로 남겼다.`;
      } catch (e) { return `못 남김: ${e.message}`; }
    },

    async submit_result(id, { summary, paths = [], reports = [] }) {
      await store.setResult(id, resultText(summary, paths, reports));
      await store.appendLog(id, '결과 제출 → 검수');
      emit('task', { id });
      return '검수로 넘겼다.';
    },

    async create_task(id, { dept, title, instruction }) {
      const nid = await store.createTask({ dept, title, instruction, parent: id });
      await store.appendLog(id, `하위 작업 [[${nid}]] → ${dept}`);
      emit('task', { id: nid });
      start(nid);
      return `${nid}를 ${dept}에 맡겼다.`;
    },

    async rename_task(id, { title, why }) {
      try {
        const r = await store.renameTask(id, title, '세션이');
        if (!r.changed) return `이미 "${r.title}"이다.`;
        if (why?.trim()) await store.appendLog(id, `이름 변경 까닭: ${why.trim()}`);
        emit('task', { id });
        return `이름을 "${r.before}" → "${r.title}"로 바꿨다.`;
      } catch (e) { return `못 바꿈: ${e.message}`; }
    },

    async write_report(id, a) {
      const { data } = store.readTask(id);
      const rid = await store.createReport({ dept: data.dept, task: id, ...a });
      return `보고서 ${rid}를 만들었다.`;
    },

    async save_unit(id, a) {
      const { data } = store.readTask(id);
      if (data.dept !== MANAGER_DEPT && a.dept !== data.dept) return `${data.dept}는 자기 부서 하위 항목만 고칠 수 있다. 다른 부서 것은 비서실에 맡긴다.`;
      try {
        const r = await store.saveUnit(a);
        await store.appendLog(id, `하위 항목 ${r.created ? '만듦' : '고침'}: [[${r.id}]]`);
        emit('vault', { changed: [r.rel] });
        return `${r.id} ${r.created ? '만들었다' : '고쳤다'} (${r.rel})`;
      } catch (e) { return `저장 못 함: ${e.message}`; }
    },

    async save_process(id, a) {
      const { data } = store.readTask(id);
      if (data.dept !== MANAGER_DEPT && a.dept !== data.dept) return `${data.dept}는 자기 부서 공정만 고칠 수 있다. 다른 부서 것은 비서실에 맡긴다.`;
      try {
        const r = await store.saveProcess(a);
        await store.appendLog(id, `공정 ${r.created ? '만듦' : '고침'}: ${a.dept}/${r.id}`);
        emit('vault', { changed: [r.rel] });
        return `공정 ${r.id} ${r.created ? '만들었다' : '고쳤다'} (${r.rel})`;
      } catch (e) { return `저장 못 함: ${e.message}`; }
    },
  };
  return brainToolSpecs().map((s) => ({ ...s, run: (taskId, args) => runs[s.name](taskId, args ?? {}) }));
}

// 도구 창구(/api/engine/tool)에서 받은 args를 그 도구의 zod 모양으로 검사한다 → { ok, data } | { ok: false, error }
export function checkArgs(name, args) {
  const spec = brainToolSpecs().find((s) => s.name === name);
  if (!spec) return { ok: false, error: `모르는 도구: ${String(name).slice(0, 40)}` };
  const r = z.object(spec.shape).safeParse(args ?? {});
  if (r.success) return { ok: true, data: r.data };
  const msg = r.error.issues.slice(0, 5).map((i) => `${i.path.join('.') || '(전체)'}: ${i.message}`).join(' · ');
  return { ok: false, error: `${name} 인자가 맞지 않음 — ${msg}` };
}
