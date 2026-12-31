import { randomBytes } from 'node:crypto';
import express, { Router, type ErrorRequestHandler } from 'express';
import { rateLimit } from 'express-rate-limit';
import * as z from 'zod/v4';

export const DRAFT_TTL_MS = 30 * 60_000;
export const DRAFT_MAX_AGE_MS = 2 * 60 * 60_000;
export const IMAGES_MAX = 20;
export const DRAFT_BYTES_MAX = 5 * 1024 * 1024;
export const TOTAL_BYTES_MAX = 100 * 1024 * 1024;
// 전역 JSON 파서의 100KB 제한을 받지 않도록 따로 정한 형식
export const DRAFT_TYPE = 'application/vnd.naver-draft+json';
const TEXT_MAX = 20_000;
const DRAFTS_PER_MIN = 5;

// 미리보기 HTML의 data: URL에 그대로 들어가므로 base64 글자만 허용한다. '/9j/'는 JPEG의 시작(FF D8 FF)이다
const jpeg = z.string().regex(/^\/9j\/[A-Za-z0-9+/]*={0,2}$/);

const photo = z.strictObject({
  n: z.int().min(1),
  kind: z.enum(['photo', 'gif', 'video', 'map']),
  /** 한 번호가 사진 묶음일 수 있다. gif는 첫 장면, video는 대표 장면. photo·gif의 null은 사용자가 뺀 사진 */
  images: z.array(jpeg).min(1).nullable(),
  /** 지도의 "장소 이름, 주소" */
  label: z.string().min(1).max(500).optional(),
}).refine(({ kind, images, label }) =>
  (kind === 'map') === (label !== undefined) &&
  (kind !== 'map' || images === null) &&
  (kind !== 'video' || (images?.length ?? 0) <= 1));

// strict: 파일 이름이나 사진 주소가 실수로 섞여 오면 받지 않는다
const draftSchema = z.strictObject({
  draftId: z.uuid(),
  title: z.string().max(100),
  blocks: z.array(z.discriminatedUnion('type', [
    z.strictObject({ type: z.literal('text'), text: z.string() }),
    z.strictObject({ type: z.literal('photo'), n: z.int() }),
  ])).min(1).max(1000),
  photos: z.array(photo),
  style: z.string().max(4000),
}).refine(({ blocks, photos }) => {
  const placed = blocks.flatMap((b) => (b.type === 'photo' ? [b.n] : []));
  return photos.every((p, i) => p.n === i + 1) &&
    placed.length === photos.length && new Set(placed).size === placed.length && placed.every((n) => n >= 1 && n <= photos.length) &&
    photos.reduce((sum, p) => sum + (p.images?.length ?? 0), 0) <= IMAGES_MAX &&
    blocks.reduce((sum, b) => sum + (b.type === 'text' ? b.text.length : 0), 0) <= TEXT_MAX;
});

export type Draft = z.infer<typeof draftSchema>;

export function parseDraft(body: Buffer): Draft | undefined {
  try {
    return draftSchema.safeParse(JSON.parse(body.toString('utf8'))).data;
  } catch {
    return undefined;
  }
}

interface Entry { draft: Draft; bytes: number; createdAt: number; expiresAt: number }

/** 사진이 든 초안. 디스크에 남기지 않으려고 메모리에만 둔다. */
export class DraftStore {
  private readonly entries = new Map<string, Entry>();

  constructor(private readonly now: () => number = Date.now) {}

  /** 전체 용량 상한을 넘으면 undefined */
  create(draft: Draft, bytes: number): { code: string; expiresAt: number } | undefined {
    this.sweep();
    let total = bytes;
    for (const entry of this.entries.values()) total += entry.bytes;
    if (total > TOTAL_BYTES_MAX) return undefined;
    const code = randomBytes(32).toString('base64url');
    const createdAt = this.now();
    const expiresAt = createdAt + DRAFT_TTL_MS;
    this.entries.set(code, { draft, bytes, createdAt, expiresAt });
    return { code, expiresAt };
  }

  sweep(): void {
    for (const [code, entry] of this.entries) if (entry.expiresAt <= this.now()) this.entries.delete(code);
  }

  private entry(code: string): Entry | undefined {
    const entry = this.entries.get(code);
    if (entry && entry.expiresAt <= this.now()) {
      this.entries.delete(code);
      return undefined;
    }
    return entry;
  }

  /** 도구가 쓸 때마다 30분 연장한다. 만든 뒤 2시간을 넘기지 않는다. */
  use(code: string): { draft: Draft; expiresAt: number } | undefined {
    const entry = this.entry(code);
    if (!entry) return undefined;
    entry.expiresAt = Math.min(this.now() + DRAFT_TTL_MS, entry.createdAt + DRAFT_MAX_AGE_MS);
    return { draft: entry.draft, expiresAt: entry.expiresAt };
  }

  peek(code: string): Draft | undefined {
    return this.entry(code)?.draft;
  }

  delete(code: string): void {
    this.entries.delete(code);
  }
}

/** 확장이 초안을 올리는 곳. 받은 코드 자체가 권한이다. */
export function draftRouter(store: DraftStore): Router {
  const router = Router();
  router.post('/api/drafts',
    rateLimit({
      windowMs: 60_000, limit: DRAFTS_PER_MIN, standardHeaders: true, legacyHeaders: false,
      handler: (_req, res) => void res.status(429).json({ errorCode: 'RATE_LIMITED' }),
    }),
    express.raw({ type: DRAFT_TYPE, limit: DRAFT_BYTES_MAX }),
    (req, res) => {
      res.set('Cache-Control', 'no-store');
      const draft = Buffer.isBuffer(req.body) ? parseDraft(req.body) : undefined;
      if (!draft) return void res.status(400).json({ errorCode: 'INVALID_INPUT' });
      const created = store.create(draft, req.body.length);
      // 본문, 코드, 말투는 로그에 남기지 않는다
      console.log(`[drafts] ok=${!!created} bytes=${req.body.length} photos=${draft.photos.length}`);
      if (!created) return void res.status(503).json({ errorCode: 'SERVER_BUSY' });
      res.status(201).json(created);
    });
  const onError: ErrorRequestHandler = (err, _req, res, _next) => {
    if (err?.type === 'entity.too.large') return void res.status(413).json({ errorCode: 'TOO_LARGE' });
    res.status(400).json({ errorCode: 'INVALID_INPUT' });
  };
  router.use('/api/drafts', onError);
  return router;
}
