import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseContent, toDocumentModel } from './document.js';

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
