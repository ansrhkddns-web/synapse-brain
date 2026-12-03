// 엔진별 모델 이름 규칙 한 곳. 화면(web/src/setup/bits.jsx)에도 같은 표가 있다 — test/setup.test.mjs가 원문을 비교한다.
//   agy: `agy models`에 `claude-opus-5-5-high`처럼 노력 꼬리가 붙은 Claude 모델도 나온다(실측 2_실측.md 3장).
//        그래서 claude-…는 꼬리(-low|-medium|-high|-xhigh|-max)가 있을 때만 받는다 — Claude용 부서 모델(claude-opus-5-5)은 여전히 건너뛴다.
export const MODEL_RULES = {
  claude: { re: /^claude-[a-z0-9.-]{3,60}$/, hint: 'claude-로 시작하는 영문·숫자·점·빼기 3~60자', placeholder: 'claude-…' },
  codex: { re: /^(?!claude-)[a-z0-9][a-z0-9._-]{1,60}$/, hint: '영문 소문자·숫자·점·빼기 2~61자 (예: gpt-…)', placeholder: 'gpt-…' },
  agy: { re: /^(?!claude-(?![a-z0-9.-]*-(?:low|medium|high|xhigh|max)$))[a-z0-9][a-z0-9._:/-]{1,80}$/, hint: '`agy models`에 나오는 이름 그대로', placeholder: '모델 이름' },
};
export const modelOk = (engine, id) => !!MODEL_RULES[engine]?.re.test(String(id ?? ''));
export const modelHint = (engine) => MODEL_RULES[engine]?.hint ?? '';
export const engineOfModel = (id) => (MODEL_RULES.claude.re.test(String(id ?? '')) ? 'claude' : null);   // 옛 문서 판별용

// CLI 엔진의 「CLI 기본값 따름」 (모델 인자를 넣지 않음)
export const CLI_DEFAULT = { id: null, label: 'CLI 기본값 따름', recommended: true };
