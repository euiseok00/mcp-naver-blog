import { test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import type { AddressInfo } from 'node:net';
import { parseContent, toDocumentModel } from './document.js';
import { JOB_MAX, JobStore, LEASE_MS, isClaudeIp, jobRouter, toolCallGuard } from './jobs.js';
import { previewPage } from './preview.js';
import { CONTENT_MAX, readDraft, writePost } from './tools.js';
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

const url = new URL('https://x.test');
function setup(over = {}) {
  let now = 0;
  const drafts = new DraftStore(() => now), jobs = new JobStore(drafts, () => now);
  return { drafts, jobs, code: drafts.create(parse(draft(over))!, 10)!.code, tick: (ms: number) => { now += ms; } };
}
const tokenOf = (r: any) => r.url.split('/d/')[1];
const only = (over: object) => ({ photos: [{ n: 1, kind: 'photo', images: [jpeg], ...over }] });

test('초안 읽기: 종류별로 AI가 아는 것', () => {
  const read = (over = {}) => { const a = setup(over); return readDraft(a.drafts, a.code).content; };
  const image = { type: 'image', data: jpeg, mimeType: 'image/jpeg' };
  const seen = read({ style: '~했어요 체' });
  assert.match((seen[0] as any).text, /멘트[\s\S]*\[사진 1\]/);
  assert.match((seen[0] as any).text, /~했어요 체/);
  assert.deepEqual(seen.at(-1), image);
  assert.match(JSON.stringify(read(only({ images: [jpeg, jpeg] }))), /사진 1 \(묶음 1\/2\)[\s\S]*사진 1 \(묶음 2\/2\)/);
  assert.match(JSON.stringify(read(only({ kind: 'gif' }))), /움직이는 GIF, 첫 장면만 보임/);
  const video = read(only({ kind: 'video' }));
  assert.match(JSON.stringify(video), /동영상, 대표 장면만 보임/);
  assert.deepEqual(video.at(-1), image);
  for (const [over, text] of [
    [{ images: null }, '사진 1: 내용 비공개'], [{ kind: 'video', images: null }, '사진 1: 동영상, 내용을 볼 수 없음'],
    [{ kind: 'map', images: null, label: '가게, 서울' }, '사진 1: 지도, 가게, 서울'],
  ] as const) {
    const c = read(only(over));
    assert.ok(c.every((x) => x.type === 'text') && JSON.stringify(c).includes(text), text);
  }
  assert.equal(readDraft(setup().drafts, 'x').isError, true);
});

test('글 올리기: 다시 써도 두 링크가 모두 열린다', () => {
  const { drafts, jobs, code } = setup();
  const one = writePost(drafts, jobs, url, code, '제목', '글\n[사진 1]');
  const two = writePost(drafts, jobs, url, code, '제목', '짧은 글');
  assert.deepEqual([(one as any).missingPhotos, (two as any).missingPhotos], [[], [1]]);
  assert.ok(jobs.get(tokenOf(one)) && jobs.get(tokenOf(two)));
  for (const [title, content] of [['', '글'], ['가\n나', '글'], ['가'.repeat(101), '글'], ['제목', ''], ['제목', '가'.repeat(CONTENT_MAX + 1)], ['제목', '**굵게**']]) {
    assert.equal((writePost(drafts, jobs, url, code, title, content) as any).errorCode, 'INVALID_INPUT');
  }
  jobs.complete(tokenOf(one));
  assert.equal(drafts.peek(code), undefined);
  assert.equal(jobs.get(tokenOf(two)), undefined); // 저장된 초안으로 또 저장하지 않는다
  assert.equal((writePost(drafts, jobs, url, code, '제목', '글') as any).errorCode, 'DRAFT_EXPIRED');
});

test('작업: 중복 저장 방지, 만료, 상한', () => {
  const { drafts, jobs, code, tick } = setup();
  const make = () => writePost(drafts, jobs, url, code, '제목', '글') as any;
  const t = tokenOf(make());
  assert.equal(typeof jobs.claim(t), 'object');
  assert.equal(jobs.claim(t), 'busy');
  jobs.release(t);
  assert.equal(typeof jobs.claim(t), 'object');
  tick(LEASE_MS);
  assert.equal(typeof jobs.claim(t), 'object');
  for (let i = 1; i < JOB_MAX; i++) make();
  assert.equal(make().errorCode, 'SERVER_BUSY');
  tick(DRAFT_TTL_MS);
  assert.equal(jobs.get(t), undefined);
});

test('미리보기: 글자를 escape하고 볼 수 없는 것은 상자로 그린다', () => {
  const page = (over: object, title: string, content: string) => {
    const { drafts, jobs, code } = setup(over);
    return previewPage(jobs.get(tokenOf(writePost(drafts, jobs, url, code, title, content)))!, drafts.peek(code)!);
  };
  const html = page({}, '<b>&', 'A < B\n[사진 1]\n## 소<제목\n> 인용\n---');
  assert.match(html, /&lt;b&gt;&amp;/);
  assert.match(html, /A &lt; B/);
  assert.doesNotMatch(html, /<b>/);
  assert.ok(html.includes(`src="data:image/jpeg;base64,${jpeg}"`));
  assert.match(html, /<h2>소&lt;제목<\/h2>[\s\S]*<blockquote>[\s\S]*<hr>/);
  assert.match(html, /id="save-slot"[^>]*data-draft-id="[0-9a-f-]{36}"/);
  assert.match(html, /AI 활용 표기/);
  assert.match(page(only({ images: null }), '제목', '[사진 1]'), /사진 1 \(AI에게 보여 주지 않음\)/);
  assert.match(page(only({ kind: 'map', images: null, label: '가<게' }), '제목', '[사진 1]'), /사진 1 \(지도: 가&lt;게\)/);
  assert.match(page({}, '제목', '글만'), /빠진 사진: 1/);
});

test('작업 API: 조회는 소비하지 않는다', async () => {
  const { drafts, jobs, code } = setup();
  const token = tokenOf(writePost(drafts, jobs, url, code, '제목', '글\n[사진 1]'));
  const draftId = drafts.peek(code)!.draftId;
  const server = express().use(jobRouter(jobs, drafts)).listen(0);
  try {
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const post = (action: string) => fetch(`${base}/api/jobs/${token}/${action}`, { method: 'POST' });
    const view = await fetch(`${base}/d/${token}`);
    assert.equal(view.status, 200);
    assert.match(view.headers.get('content-security-policy')!, /default-src 'none'/);
    assert.equal(view.headers.get('referrer-policy'), 'no-referrer');
    const claimed = await (await post('claim')).json() as any;
    assert.equal(claimed.draftId, draftId);
    assert.deepEqual(claimed.documentModel.document.components.map((c: any) => c['@ctype']), ['documentTitle', 'text', 'mcpPhoto']);
    const busy = await post('claim');
    assert.deepEqual([busy.status, await busy.json()], [409, { errorCode: 'IN_PROGRESS' }]);
    assert.equal((await post('release')).status, 204);
    assert.equal((await post('claim')).status, 200);
    assert.equal((await post('complete')).status, 204);
    assert.equal((await post('claim')).status, 404);
    assert.equal((await fetch(`${base}/d/${token}`)).status, 404);
  } finally {
    server.close();
  }
});

test('만료된 초안과 작업은 요청이 없어도 지울 수 있다', () => {
  const { drafts, jobs, code, tick } = setup();
  writePost(drafts, jobs, url, code, '제목', '글');
  tick(DRAFT_TTL_MS);
  drafts.sweep();
  jobs.sweep();
  assert.deepEqual([(drafts as any).entries.size, (jobs as any).jobs.size], [0, 0]);
});

test('도구 호출 제한: 배치 거부, Claude 대역 구분', async () => {
  assert.deepEqual(['160.79.106.129', '::ffff:160.79.106.129', '8.8.8.8', undefined].map((ip) => isClaudeIp(ip)), [true, true, false, false]);
  const server = express().use(express.json()).post('/mcp', ...toolCallGuard(), (_req, res) => void res.json({})).listen(0);
  try {
    const call = (body: unknown) => fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`,
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.status);
    assert.equal(await call([{ method: 'tools/call' }]), 400);
    const codes = [];
    for (let i = 0; i < 21; i++) codes.push(await call({ method: 'tools/call' }));
    assert.deepEqual([codes[19], codes[20]], [200, 429]);
    assert.equal(await call({ method: 'tools/list' }), 200);
  } finally {
    server.close();
  }
});
