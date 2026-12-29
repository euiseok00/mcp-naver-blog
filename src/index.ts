import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { createMcpExpressApp } from '@modelcontextprotocol/sdk/server/express.js';
import { DraftStore, draftRouter } from './drafts.js';
import { JobStore, jobRouter, toolCallGuard } from './jobs.js';
import { registerTools } from './tools.js';

const PORT = Number(process.env.PORT ?? 3000);
// 외부에서 보이는 주소 (Railway 도메인). 링크와 allowedHosts에 쓴다
if (process.env.PUBLIC_URL === '') throw new Error('PUBLIC_URL이 비어 있습니다. 서비스 주소를 넣으세요.');
const PUBLIC_URL = new URL(process.env.PUBLIC_URL ?? `http://localhost:${PORT}`);

const drafts = new DraftStore();
const jobs = new JobStore(drafts);
// 요청이 없어도 만료된 사진과 글을 메모리에서 지운다
setInterval(() => { drafts.sweep(); jobs.sweep(); }, 60_000).unref();

const app = createMcpExpressApp({
  host: '0.0.0.0',
  allowedHosts: [...new Set([PUBLIC_URL.hostname, 'localhost', '127.0.0.1'])],
});
// Railway: X-Forwarded-For = "클라이언트, 엣지" + 내부 홉. 2홉을 믿어야 req.ip가 클라이언트다 (mcp-tistory에서 2026-11-05 실측)
app.set('trust proxy', 2);

app.use(draftRouter(drafts));
app.use(jobRouter(jobs, drafts));

// 인증 없음: 256비트 코드를 아는 사람만 초안을 읽을 수 있고, 저장은 사용자의 버튼 클릭으로만 한다
app.post('/mcp', ...toolCallGuard(), async (req, res) => {
  const server = new McpServer({ name: 'naver-blog-mcp', version: '1.0.0' });
  registerTools(server, drafts, jobs, PUBLIC_URL);
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on('close', () => {
    transport.close();
    server.close();
  });
  try {
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (e) {
    console.error('MCP 요청 처리 실패:', (e as Error).message);
    if (!res.headersSent) res.status(500).json({ jsonrpc: '2.0', error: { code: -32603, message: 'Internal server error' }, id: null });
  }
});

// stateless 모드는 GET(SSE 스트림)·DELETE(세션 종료)를 쓰지 않는다
app.all('/mcp', (_req, res) => {
  res.status(405).set('Allow', 'POST').json({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed' }, id: null });
});

app.listen(PORT, () => console.log(`naver-blog-mcp listening on :${PORT}, MCP endpoint ${new URL('/mcp', PUBLIC_URL).href}`));
