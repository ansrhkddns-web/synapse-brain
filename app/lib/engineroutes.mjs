// /api/engine/* — Codex·agy 실행이 띄운 brain-mcp(scripts/brain-mcp.mjs)가 두뇌 도구를 부르는 창구.
//   브라우저에서 온 요청(Origin 머리말)은 받지 않는다. 실행마다 새로 만든 토큰(x-brain-run)이 있어야 하고, 실행이 끝나면 그 토큰은 버려진다.
import { StoreError } from './store.mjs';

export const TOOL_BODY_MAX = 256 * 1024;

export function mountEngine(route, { runner }) {
  route('POST', '/api/engine/tool', async (req) => {
    if (req.headers.origin) throw new StoreError('브라우저에서 온 요청은 받지 않아요', 403);
    const token = String(req.headers['x-brain-run'] ?? '');
    if (!token) throw new StoreError('실행 토큰이 없어요', 401);
    if (Number(req.headers['content-length'] ?? 0) > TOOL_BODY_MAX) throw new StoreError('요청이 너무 커요 (256KB까지)', 413);
    const b = (await req.json()) ?? {};
    if (JSON.stringify(b).length > TOOL_BODY_MAX) throw new StoreError('요청이 너무 커요 (256KB까지)', 413);
    const r = await runner.toolCall(token, String(b.tool ?? ''), b.args ?? {}, b.task ?? null);
    if (r.status !== 200) throw new StoreError(r.error, r.status);
    return { text: r.text };
  });
}
