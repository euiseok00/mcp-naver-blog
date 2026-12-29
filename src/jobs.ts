import { randomBytes } from 'node:crypto';
import { BlockList } from 'node:net';
import { Router, type RequestHandler } from 'express';
import { ipKeyGenerator, rateLimit } from 'express-rate-limit';
import { toDocumentModel, type Block } from './document.js';
import type { DraftStore } from './drafts.js';
import { expiredPage, previewPage } from './preview.js';

export const LEASE_MS = 60_000;
export const JOB_MAX = 500;
// 글 하나에 도구를 두 번(읽기, 올리기) 부른다
const TOOL_CALLS_PER_MIN = 20;
const PAGE_REQUESTS_PER_MIN = 60;
// Claude 커넥터 요청은 모든 사용자가 Anthropic 공용 IP에서 온다. IP별로 세면 전원이 한도를 나눠 쓴다.
// shortcut: Claude 사용자 전체가 이 한도 하나를 공유한다. 사용자가 늘면 사용자 식별(인증)을 붙인다.
const CLAUDE_TOOL_CALLS_PER_MIN = 60;

// https://platform.claude.com/docs/en/api/ip-addresses 의 아웃바운드 대역. 바뀌면 공지된다
const claudeOutbound = new BlockList();
claudeOutbound.addSubnet('160.79.104.0', 21, 'ipv4');
claudeOutbound.addSubnet('153.61.208.0', 20, 'ipv4');
export const isClaudeIp = (ip = '') => {
  const v4 = ip.replace(/^::ffff:/, '');
  return /^\d+\.\d+\.\d+\.\d+$/.test(v4) && claudeOutbound.check(v4, 'ipv4');
};

export interface Job {
  title: string;
  blocks: Block[];
  /** 본문에 넣지 않은 사진 번호 */
  missing: number[];
  code: string;
  expiresAt: number;
  leaseUntil: number;
}

/** 저장 대기 글. 초안과 함께 만료되고, 초안이 지워지면 함께 사라진다. */
export class JobStore {
  private readonly jobs = new Map<string, Job>();

  constructor(private readonly drafts: DraftStore, private readonly now: () => number = Date.now) {}

  /** 전체 상한을 넘으면 undefined */
  create(job: Omit<Job, 'leaseUntil'>): string | undefined {
    this.sweep();
    if (this.jobs.size >= JOB_MAX) return undefined;
    const token = randomBytes(32).toString('base64url');
    this.jobs.set(token, { ...job, leaseUntil: 0 });
    return token;
  }

  sweep(): void {
    for (const token of this.jobs.keys()) this.get(token);
  }

  get(token: string): Job | undefined {
    const job = this.jobs.get(token);
    if (job && (job.expiresAt <= this.now() || !this.drafts.peek(job.code))) {
      this.jobs.delete(token);
      return undefined;
    }
    return job;
  }

  /** 다른 탭이 저장 중이면(lease 유효) 'busy'. 중복 저장을 막는다. */
  claim(token: string): Job | 'busy' | undefined {
    const job = this.get(token);
    if (!job) return undefined;
    if (job.leaseUntil > this.now()) return 'busy';
    job.leaseUntil = this.now() + LEASE_MS;
    return job;
  }

  complete(token: string): void {
    const job = this.jobs.get(token);
    if (job) this.drafts.delete(job.code);
    this.jobs.delete(token);
  }

  release(token: string): void {
    const job = this.jobs.get(token);
    if (job) job.leaseUntil = 0;
  }
}

/** POST /mcp 앞에 둔다. tools/call만 제한한다. Claude 대역은 공용 한도 하나, 그 밖은 IP별. */
export function toolCallGuard(): RequestHandler[] {
  const reject = (req: Parameters<RequestHandler>[0], res: Parameters<RequestHandler>[1], status: number, message: string) =>
    res.status(status).json({ jsonrpc: '2.0', error: { code: -32000, message }, id: req.body?.id ?? null });
  return [
    // 배치 한 건으로 여러 번 부르면 횟수 제한을 우회하므로 막는다
    (req, res, next) => {
      if (Array.isArray(req.body) && req.body.some((m) => m?.method === 'tools/call')) {
        return void reject(req, res, 400, 'tools/call은 배치로 보낼 수 없습니다.');
      }
      next();
    },
    rateLimit({
      windowMs: 60_000,
      limit: (req) => (isClaudeIp(req.ip) ? CLAUDE_TOOL_CALLS_PER_MIN : TOOL_CALLS_PER_MIN),
      keyGenerator: (req) => (isClaudeIp(req.ip) ? 'claude' : ipKeyGenerator(req.ip ?? '')),
      standardHeaders: true,
      legacyHeaders: false,
      skip: (req) => req.body?.method !== 'tools/call',
      handler: (req, res) => void reject(req, res, 429, '요청이 너무 많습니다. 잠시 후 다시 시도하세요.'),
    }),
  ];
}

/** 미리보기와 확장용 API. 256비트 토큰 자체가 권한이다. */
export function jobRouter(jobs: JobStore, drafts: DraftStore): Router {
  const router = Router();
  router.use(['/d', '/api/jobs'], rateLimit({ windowMs: 60_000, limit: PAGE_REQUESTS_PER_MIN, standardHeaders: true, legacyHeaders: false }));

  // GET은 작업을 소비하지 않는다. 링크 미리보기 봇이 작업을 없애면 안 된다.
  router.get('/d/:token', (req, res) => {
    res.set({
      // 확장의 content script는 이 CSP의 영향을 받지 않는다
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      'Referrer-Policy': 'no-referrer',
      'Cache-Control': 'no-store',
      'X-Robots-Tag': 'noindex',
    });
    const job = jobs.get(req.params.token);
    const draft = job && drafts.peek(job.code);
    if (!job || !draft) return void res.status(404).type('html').send(expiredPage());
    res.type('html').send(previewPage(job, draft));
  });

  router.post('/api/jobs/:token/claim', (req, res) => {
    res.set('Cache-Control', 'no-store');
    const job = jobs.claim(req.params.token);
    if (job === 'busy') return void res.status(409).json({ errorCode: 'IN_PROGRESS' });
    const draft = job && drafts.peek(job.code);
    if (!job || !draft) return void res.status(404).json({ errorCode: 'LINK_EXPIRED' });
    res.json({ draftId: draft.draftId, documentModel: toDocumentModel(job.title, job.blocks) });
  });

  router.post('/api/jobs/:token/complete', (req, res) => {
    jobs.complete(req.params.token);
    res.status(204).end();
  });

  router.post('/api/jobs/:token/release', (req, res) => {
    jobs.release(req.params.token);
    res.status(204).end();
  });

  return router;
}
