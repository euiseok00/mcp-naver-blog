import { randomBytes, randomUUID } from 'node:crypto';

/** 없으면 왼쪽 */
type Align = 'center' | 'right';
// 네이버 인용구 모양. 표시가 없으면 기본(따옴표)
const QUOTES = { 세로선: 'quotation_line', 말풍선: 'quotation_bubble', 밑줄: 'quotation_underline', 포스트잇: 'quotation_postit', 프레임: 'quotation_corner' };
type QuoteLayout = (typeof QUOTES)[keyof typeof QUOTES];

export type Block =
  | { type: 'text'; lines: string[]; align?: Align }
  | { type: 'heading'; text: string; align?: Align }
  | { type: 'quote'; lines: string[]; align?: Align; layout?: QuoteLayout }
  | { type: 'divider'; layout?: string }
  | { type: 'photo'; n: number };

export type ParseResult = { ok: true; blocks: Block[]; missing: number[] } | { ok: false; message: string };

// 마크다운 라이브러리를 쓰면 "좋아요~ 최고~"가 취소선, "2026. 12. 30."이 목록이 된다. 그래서 줄 단위로 직접 읽는다
const UNSUPPORTED: [RegExp, string][] = [
  [/^\s*```/, '코드 블록은 쓸 수 없습니다. 일반 문장으로 쓰세요.'],
  [/^#(#{2,})?\s/, '소제목은 "## 제목" 한 가지만 쓸 수 있습니다.'],
  [/^\s*\|?\s*:?-{3,}:?\s*\|/, '표는 쓸 수 없습니다. 문장이나 줄로 나눠 쓰세요.'],
  [/\[(사진|동영상|지도|스티커)( 묶음( \d+장)?)?\]/, '[사진], [지도], [스티커] 같은 자리 표시는 쓸 수 없습니다. 초안의 사진·동영상·지도를 [사진 N]으로 넣으세요.'],
  [/!\[[^\]]*\]\(/, '새 이미지는 넣을 수 없습니다. 초안의 사진은 [사진 N]으로 넣으세요.'],
  [/\[[^\]]+\]\((https?:|mailto:|\/|#)/i, '링크 서식은 쓸 수 없습니다. 주소를 그대로 쓰세요.'],
  [/\*\*\S(.*?\S)?\*\*/, '굵게는 **가 아니라 {굵게|글}로 쓰세요.'],
  [/<\/?[a-z][^<>]*>/i, 'HTML 태그는 쓸 수 없습니다.'],
];

export type Span = { text: string; bold?: true; size?: number; color?: string };
const SIZES = [11, 13, 15, 16, 19, 24, 28, 30, 34, 38];
const MARK = '(?:굵게|\\d+|#[0-9a-fA-F]{6})';
const SPAN = new RegExp(`\\{(${MARK}(?:\\s+${MARK})*)\\|([^{}]*)\\}`);
const BROKEN_SPAN = new RegExp(`\\{${MARK}[^{}|]*\\|`);
const BASE_LINE = /^\s*\[(?:크기 (\d+)|색 (#[0-9a-fA-F]{6}))\]\s*$/;

/** "가{굵게 19 #ff0010|나}"를 글자 모양이 같은 조각으로 나눈다 */
export function spansOf(line: string): Span[] {
  // 그룹이 두 개라서 [글, 모양, 글, 글, 모양, 글, ...] 순서로 나뉜다
  const parts = line.split(SPAN);
  const spans: Span[] = [];
  for (let i = 0; i < parts.length; i += 3) {
    if (parts[i]) spans.push({ text: parts[i]! });
    if (!parts[i + 2]) continue;
    const span: Span = { text: parts[i + 2]! };
    for (const mark of parts[i + 1]!.split(/\s+/)) {
      if (mark === '굵게') span.bold = true;
      else if (mark.startsWith('#')) span.color = mark.toLowerCase();
      else span.size = Number(mark);
    }
    spans.push(span);
  }
  return spans.length ? spans : [{ text: '' }];
}

/** 본문 기본 크기와 색을, 따로 정하지 않은 글자에 붙인다 */
function withBase(line: string, base: Pick<Span, 'size' | 'color'>): string {
  if (!base.size && !base.color) return line;
  return spansOf(line).map(({ text, bold, size = base.size, color = base.color }) =>
    (/[{}]/.test(text) || !text ? text : `{${[bold && '굵게', size, color].filter(Boolean).join(' ')}|${text}}`)).join('');
}

const PHOTO = /\[사진\s*(\d+)\]/;
const PHOTO_LINE = /^\s*\[사진\s*(\d+)\]\s*$/;

const ALIGN_LINE = /^\s*\[(왼쪽|가운데|오른쪽)\]\s*$/;
const QUOTE_SHAPE = new RegExp(`^\\[(${Object.keys(QUOTES).join('|')})\\]\\s*`);

export function parseContent(content: string, photoNumbers: number[]): ParseResult {
  const blocks: Block[] = [];
  const used = new Set<number>();
  let blank = false;
  let aligned: { align?: Align } = {};
  const base: Pick<Span, 'size' | 'color'> = {};

  for (const [i, line] of content.split(/\r?\n/).entries()) {
    const fail = (message: string): ParseResult => ({ ok: false, message: `${i + 1}번째 줄: ${message}` });
    const last = blocks.at(-1);
    if (!line.trim()) {
      blank = true;
      continue;
    }
    const alignLine = line.match(ALIGN_LINE);
    if (alignLine) {
      aligned = alignLine[1] === '가운데' ? { align: 'center' } : alignLine[1] === '오른쪽' ? { align: 'right' } : {};
      continue;
    }
    const badSize = (size?: number) => size !== undefined && !SIZES.includes(size);
    const sizeMessage = `글자 크기는 ${SIZES.join(', ')}만 쓸 수 있습니다.`;
    const baseLine = line.match(BASE_LINE);
    if (baseLine) {
      if (baseLine[2]) base.color = baseLine[2].toLowerCase();
      else if (badSize(Number(baseLine[1]))) return fail(sizeMessage);
      else base.size = Number(baseLine[1]);
      continue;
    }
    const spans = spansOf(line);
    if (spans.some(({ size }) => badSize(size))) return fail(sizeMessage);
    if (spans.some(({ text }) => BROKEN_SPAN.test(text))) return fail('글자 모양은 한 줄 안에서 {굵게 19 #ff0010|글}처럼 닫고, 겹쳐 쓰지 마세요.');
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
      blocks.push({ type: 'heading', text: line.slice(3).trim(), ...aligned });
    } else if (/^\s*---(\s+[1-7])?\s*$/.test(line)) {
      const shape = line.match(/[1-7]/)?.[0];
      blocks.push({ type: 'divider', ...(shape && { layout: `line${shape}` }) });
    } else if (/^> ?/.test(line)) {
      const text = line.replace(/^> ?/, '');
      const shape = text.match(QUOTE_SHAPE);
      if (last?.type === 'quote' && !afterBlank && !shape && last.align === aligned.align) last.lines.push(text);
      else blocks.push({ type: 'quote', lines: [text.replace(QUOTE_SHAPE, '')], ...aligned, ...(shape && { layout: QUOTES[shape[1] as keyof typeof QUOTES] }) });
    } else if (last?.type === 'text' && last.align === aligned.align) {
      if (afterBlank) last.lines.push('');
      last.lines.push(withBase(line, base));
    } else {
      // 정렬만 바뀐 글 사이의 빈 줄은 남긴다
      if (last?.type === 'text' && afterBlank) last.lines.push('');
      blocks.push({ type: 'text', lines: [withBase(line, base)], ...aligned });
    }
  }
  if (!blocks.length) return { ok: false, message: '본문이 비어 있습니다.' };
  return { ok: true, blocks, missing: photoNumbers.filter((n) => !used.has(n)) };
}

const seId = () => `SE-${randomUUID()}`;
const textNode = ({ text, bold, size, color }: Span) => ({
  id: seId(), value: text,
  ...((bold || size || color) && { style: { ...(bold && { bold }), ...(size && { fontSizeCode: `fs${size}` }), ...(color && { fontColor: color }), '@ctype': 'nodeStyle' } }),
  '@ctype': 'textNode',
});
// shortcut: 글자 모양과 정렬(style), 인용구·구분선 모양(layout)은 아직 네이버에서 저장을 확인하지 않았다. 열리지 않으면 에디터에서 만든 글의 구조와 비교한다
const paragraph = (value: string, align?: Align) => ({
  id: seId(), nodes: spansOf(value).map(textNode), ...(align && { style: { align, '@ctype': 'paragraphStyle' } }), '@ctype': 'paragraph',
});
const component = (ctype: string, fields: object = {}) => ({ id: seId(), layout: 'default', ...fields, '@ctype': ctype });

function toComponent(block: Block) {
  const paragraphs = (lines: string[], align?: Align) => lines.map((line) => paragraph(line, align));
  switch (block.type) {
    case 'text': return component('text', { value: paragraphs(block.lines, block.align) });
    case 'heading': return component('sectionTitle', { title: [paragraph(block.text, block.align)] });
    case 'quote': return component('quotation', { value: paragraphs(block.lines, block.align), source: null, ...(block.layout && { layout: block.layout }) });
    case 'divider': return component('horizontalLine', block.layout ? { layout: block.layout } : {});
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
        component('documentTitle', { title: [{ id: seId(), nodes: [textNode({ text: title })], '@ctype': 'paragraph' }], subTitle: null, align: 'left' }),
        ...blocks.map(toComponent),
      ],
      di: { dif: false, dio: [{ dis: 'N', dia: { t: 0, p: 0, st: 12, sk: 1 } }] },
    },
  };
}
