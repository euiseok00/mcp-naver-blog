import { randomBytes, randomUUID } from 'node:crypto';

export type Block =
  | { type: 'text'; lines: string[] }
  | { type: 'heading'; text: string }
  | { type: 'quote'; lines: string[] }
  | { type: 'divider' }
  | { type: 'photo'; n: number };

export type ParseResult = { ok: true; blocks: Block[]; missing: number[] } | { ok: false; message: string };

// 마크다운 라이브러리를 쓰면 "좋아요~ 최고~"가 취소선, "2026. 12. 30."이 목록이 된다. 그래서 줄 단위로 직접 읽는다
const UNSUPPORTED: [RegExp, string][] = [
  [/^\s*```/, '코드 블록은 쓸 수 없습니다. 일반 문장으로 쓰세요.'],
  [/^#(#{2,})?\s/, '소제목은 "## 제목" 한 가지만 쓸 수 있습니다.'],
  [/^\s*\|?\s*:?-{3,}:?\s*\|/, '표는 쓸 수 없습니다. 문장이나 줄로 나눠 쓰세요.'],
  [/!\[[^\]]*\]\(/, '새 이미지는 넣을 수 없습니다. 초안의 사진은 [사진 N]으로 넣으세요.'],
  [/\[[^\]]+\]\((https?:|mailto:|\/|#)/i, '링크 서식은 쓸 수 없습니다. 주소를 그대로 쓰세요.'],
  [/\*\*\S(.*?\S)?\*\*/, '굵게(**)는 쓸 수 없습니다. ** 없이 쓰세요.'],
  [/<\/?[a-z][^<>]*>/i, 'HTML 태그는 쓸 수 없습니다.'],
];

const PHOTO = /\[사진\s*(\d+)\]/;
const PHOTO_LINE = /^\s*\[사진\s*(\d+)\]\s*$/;

export function parseContent(content: string, photoNumbers: number[]): ParseResult {
  const blocks: Block[] = [];
  const used = new Set<number>();
  let blank = false;

  for (const [i, line] of content.split(/\r?\n/).entries()) {
    const fail = (message: string): ParseResult => ({ ok: false, message: `${i + 1}번째 줄: ${message}` });
    const last = blocks.at(-1);
    if (!line.trim()) {
      blank = true;
      continue;
    }
    const afterBlank = blank;
    blank = false;

    const bad = UNSUPPORTED.find(([pattern]) => pattern.test(line));
    if (bad) return fail(bad[1]);

    const photo = line.match(PHOTO_LINE);
    if (photo) {
      const n = Number(photo[1]);
      if (!photoNumbers.includes(n)) return fail(`[사진 ${n}]은 초안에 없습니다.`);
      if (used.has(n)) return fail(`[사진 ${n}]을 두 번 넣었습니다. 한 번만 넣으세요.`);
      used.add(n);
      blocks.push({ type: 'photo', n });
    } else if (PHOTO.test(line)) {
      return fail('[사진 N]은 다른 글 없이 한 줄에 따로 쓰세요.');
    } else if (/^## +\S/.test(line)) {
      blocks.push({ type: 'heading', text: line.slice(3).trim() });
    } else if (/^\s*---\s*$/.test(line)) {
      blocks.push({ type: 'divider' });
    } else if (/^> ?/.test(line)) {
      const text = line.replace(/^> ?/, '');
      if (last?.type === 'quote' && !afterBlank) last.lines.push(text);
      else blocks.push({ type: 'quote', lines: [text] });
    } else if (last?.type === 'text') {
      if (afterBlank) last.lines.push('');
      last.lines.push(line);
    } else {
      blocks.push({ type: 'text', lines: [line] });
    }
  }
  if (!blocks.length) return { ok: false, message: '본문이 비어 있습니다.' };
  return { ok: true, blocks, missing: photoNumbers.filter((n) => !used.has(n)) };
}

const seId = () => `SE-${randomUUID()}`;
const paragraph = (value: string) => ({ id: seId(), nodes: [{ id: seId(), value, '@ctype': 'textNode' }], '@ctype': 'paragraph' });
const component = (ctype: string, fields: object = {}) => ({ id: seId(), layout: 'default', ...fields, '@ctype': ctype });

function toComponent(block: Block) {
  switch (block.type) {
    case 'text': return component('text', { value: block.lines.map(paragraph) });
    case 'heading': return component('sectionTitle', { title: [paragraph(block.text)] });
    case 'quote': return component('quotation', { value: block.lines.map(paragraph), source: null });
    case 'divider': return component('horizontalLine');
    // 네이버 사진 정보는 확장에만 있다. 확장이 저장 직전에 이 자리를 원본으로 바꾼다
    case 'photo': return { '@ctype': 'mcpPhoto', n: block.n };
  }
}

const BASE32 = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** 비공식 형식이다. 네이버 에디터에서 저장과 열기를 확인했다 (2026-12-30) */
export function toDocumentModel(title: string, blocks: Block[]) {
  return {
    documentId: '',
    document: {
      version: '2.10.2',
      theme: 'default',
      language: 'ko-KR',
      id: [...randomBytes(26)].map((b) => BASE32[b % 32]).join(''),
      components: [
        component('documentTitle', { title: [paragraph(title)], subTitle: null, align: 'left' }),
        ...blocks.map(toComponent),
      ],
      di: { dif: false, dio: [{ dis: 'N', dia: { t: 0, p: 0, st: 12, sk: 1 } }] },
    },
  };
}
