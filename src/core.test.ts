import { test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import type { AddressInfo } from 'node:net';
import { parseContent, toDocumentModel } from './document.js';
import { DRAFT_BYTES_MAX, DRAFT_MAX_AGE_MS, DRAFT_TTL_MS, DRAFT_TYPE, DraftStore, TOTAL_BYTES_MAX, draftRouter, parseDraft } from './drafts.js';

test('본문: 지원하는 블록과 빠진 사진', () => {
  const r = parseContent('안녕\n\n반가워\n[사진 2]\n## 맛\n> 한 줄\n> 두 줄\n---\n끝', [1, 2]);
  assert.deepEqual(r, { ok: true, missing: [1], blocks: [
    { type: 'text', lines: ['안녕', '', '반가워'] }, { type: 'photo', n: 2 }, { type: 'heading', text: '맛' },
    { type: 'quote', lines: ['한 줄', '두 줄'] }, { type: 'divider' }, { type: 'text', lines: ['끝'] },
  ] });
  // 다른 블록과 맞닿은 빈 줄은 버리고, CRLF도 읽는다
  assert.deepEqual(parseContent('가\r\n\r\n[사진 1]\r\n\r\n나\r\n', [1]), { ok: true, missing: [], blocks: [
    { type: 'text', lines: ['가'] }, { type: 'photo', n: 1 }, { type: 'text', lines: ['나'] },
  ] });
  assert.equal(parseContent(' \n\n', []).ok, false);
});

test('본문: 평범한 한국어를 서식으로 오해하지 않는다', () => {
  const lines = ['맛있어요~ 최고~', '2026. 12. 30.', '- 위치: 서울', '#맛집 #서울', 'A & B < C', '3 * 4 * 5', 'https://example.com/a_b_c',
    '별점 ** 다섯 개', '<3 좋아요 >_<', '[주차] (무료)'];
  assert.deepEqual(parseContent(lines.join('\n'), []), { ok: true, missing: [], blocks: [{ type: 'text', lines }] });
});

test('본문: 지원하지 않는 형식과 잘못된 사진 번호를 거부', () => {
  for (const bad of ['**굵게**', '```\na\n```', '|a|b|\n|---|---|', '![a](b)', '[a](https://b.c)', '<b>a</b>', '# 제목', '### 제목',
    '[사진 3]', '[사진 1]\n[사진 1]', '이 [사진 1] 봐', '## **굵은 제목**', '> <i>인용</i>']) {
    assert.equal(parseContent(bad, [1]).ok, false, bad);
  }
  const r = parseContent('가\n**나**', []);
  assert.match(r.ok ? '' : r.message, /2번째 줄/);
});

test('documentModel: 제목, 문단, 사진 자리', () => {
  const c: any[] = toDocumentModel('제목', [{ type: 'text', lines: ['가', ''] }, { type: 'photo', n: 1 }]).document.components;
  assert.deepEqual(c.map((x) => x['@ctype']), ['documentTitle', 'text', 'mcpPhoto']);
  assert.deepEqual(c[1].value.map((p: any) => p.nodes[0].value), ['가', '']);
  assert.equal(c[2].n, 1);
  // 네이버에서 확인한 구조 (2026-12-30)
  const f: any[] = toDocumentModel('제목', [{ type: 'heading', text: '맛' }, { type: 'quote', lines: ['가', '나'] }, { type: 'divider' }]).document.components;
  assert.equal(f[1].title[0].nodes[0].value, '맛');
  assert.deepEqual([f[2]['@ctype'], f[2].source, f[2].value.length], ['quotation', null, 2]);
  assert.deepEqual([f[3]['@ctype'], f[3].layout], ['horizontalLine', 'default']);
});

const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0]).toString('base64');
const draft = (over = {}) => ({ draftId: crypto.randomUUID(), title: '제목', style: '',
  blocks: [{ type: 'text', text: '멘트' }, { type: 'photo', n: 1 }], photos: [{ n: 1, kind: 'photo', images: [jpeg] }], ...over });
const parse = (d: unknown) => parseDraft(Buffer.from(JSON.stringify(d)));

test('초안 검사', () => {
  const photo = (over: object) => ({ photos: [{ n: 1, kind: 'photo', images: [jpeg], ...over }] });
  for (const over of [{}, { title: '' }, photo({ images: null }), photo({ images: [jpeg, jpeg] }), photo({ kind: 'gif' }),
    photo({ kind: 'video', images: null }), photo({ kind: 'video' }), photo({ kind: 'map', images: null, label: '가게, 서울' })]) {
    assert.ok(parse(draft(over)), JSON.stringify(over));
  }
  for (const over of [
    { fileName: '홍길동.png' }, photo({ src: 'https://x' }), photo({ kind: 'video', images: [jpeg, jpeg] }),
    photo({ kind: 'map', images: null }), photo({ kind: 'map', label: 'x' }), photo({ label: 'x' }), photo({ n: 2 }),
    photo({ images: [] }), photo({ images: ['PHN2Zz4='] }), photo({ images: [`${jpeg}"><script>`] }), photo({ images: Array(21).fill(jpeg) }),
    { photos: [] }, { blocks: [{ type: 'text', text: '사진 없음' }] }, { blocks: [{ type: 'photo', n: 1 }, { type: 'photo', n: 1 }] },
    { style: '가'.repeat(2001) }, { title: '가'.repeat(101) }, { draftId: 'x' },
    { blocks: [{ type: 'text', text: '가'.repeat(15_000) }, { type: 'text', text: '가'.repeat(15_000) }, { type: 'photo', n: 1 }] },
  ]) assert.equal(parse(draft(over)), undefined, JSON.stringify(over).slice(0, 80));
  assert.equal(parseDraft(Buffer.from('{')), undefined);
});

test('초안 보관: 연장, 2시간 상한, 합계 상한, 삭제', () => {
  let now = 0;
  const s = new DraftStore(() => now);
  const { code } = s.create(parse(draft())!, 1000)!;
  assert.match(code, /^[\w-]{43}$/);
  for (now = 0; now < DRAFT_MAX_AGE_MS; now += 20 * 60_000) assert.ok(s.use(code));
  assert.equal(s.use(code), undefined);
  assert.equal(s.create(parse(draft())!, TOTAL_BYTES_MAX + 1), undefined);
  const again = s.create(parse(draft())!, TOTAL_BYTES_MAX)!; // 만료된 초안의 용량이 비워졌다
  assert.equal(s.create(parse(draft())!, 1), undefined);
  s.delete(again.code);
  const last = s.create(parse(draft())!, TOTAL_BYTES_MAX)!;
  // peek은 만료를 연장하지 않는다
  now += DRAFT_TTL_MS - 1;
  assert.ok(s.peek(last.code));
  now += 1;
  assert.equal(s.peek(last.code), undefined);
});

test('POST /api/drafts: 접수, 형식·크기·횟수 제한', async () => {
  const store = new DraftStore();
  // 실제 서버처럼 전역 JSON 파서(100KB) 뒤에 둔다
  const server = express().use(express.json()).use(draftRouter(store)).listen(0);
  try {
    const send = (body: string, type = DRAFT_TYPE) => fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/drafts`,
      { method: 'POST', headers: { 'Content-Type': type }, body });
    const big = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(300_000)]).toString('base64');
    const ok = await send(JSON.stringify(draft({ photos: [{ n: 1, kind: 'photo', images: [big] }] })));
    assert.equal(ok.status, 201);
    const { code, expiresAt } = await ok.json() as { code: string; expiresAt: number };
    assert.ok(expiresAt > Date.now());
    assert.equal(store.peek(code)?.title, '제목');

    const wrongType = await send(JSON.stringify(draft()), 'application/json');
    assert.deepEqual([wrongType.status, await wrongType.json()], [400, { errorCode: 'INVALID_INPUT' }]);
    const tooBig = await send('x'.repeat(DRAFT_BYTES_MAX + 1));
    assert.deepEqual([tooBig.status, await tooBig.json()], [413, { errorCode: 'TOO_LARGE' }]);
    for (let i = 0; i < 2; i++) assert.equal((await send('{')).status, 400);
    const limited = await send('{');
    assert.deepEqual([limited.status, await limited.json()], [429, { errorCode: 'RATE_LIMITED' }]);
  } finally {
    server.close();
  }
});
