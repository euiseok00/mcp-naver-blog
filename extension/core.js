// 브라우저 API를 쓰지 않는 순수 함수. src/core.test.ts에서 바로 테스트한다.

export const imagesOf = (slot) => slot.images ?? [slot];

const isImage = (c) => c['@ctype'] === 'image' || Array.isArray(c.images);

/** 'photo' | 'gif' | 'video' | 'map'. 묶음에 GIF가 하나라도 있으면 'gif' */
export function kindOf(slot) {
  if (slot['@ctype'] === 'video') return 'video';
  if (slot['@ctype'] === 'placesMap') return 'map';
  return imagesOf(slot).some((image) => image.format === 'animated') ? 'gif' : 'photo';
}

/** 지도의 "장소 이름, 주소". 지도가 아니면 undefined */
export function labelOf(slot) {
  if (kindOf(slot) !== 'map') return undefined;
  const places = (slot.places ?? []).map((p) => [p.name, p.address].filter(Boolean).join(', ')).filter(Boolean);
  return places.join('\n').slice(0, 500) || '장소 정보 없음';
}

/** 네이버 문서 조각에서 문단을 찾아 줄바꿈으로 잇는다 */
function textOf(value) {
  const lines = [];
  const inline = (v) => (Array.isArray(v) ? v.map(inline).join('') : typeof v?.value === 'string' ? v.value : v?.nodes ? inline(v.nodes) : '');
  const walk = (v) => {
    if (Array.isArray(v)) v.forEach(walk);
    else if (v?.['@ctype'] === 'paragraph') lines.push(inline(v.nodes));
    else if (v && typeof v === 'object') Object.values(v).forEach(walk);
  };
  walk(value);
  return lines.join('\n').trim();
}

/**
 * 네이버 문서 → { title, blocks, slots, skipped } 또는 { errorCode: 'EMPTY' | 'UPLOADING' }
 * slots: 사진·GIF·동영상·지도의 네이버 원본. slots[0]이 사진 1이다. 브라우저 밖으로 보내지 않는다.
 * skipped: 새 글에서 빠지는 요소 수
 */
export function toDraft({ components }) {
  let title = '';
  let skipped = 0;
  const blocks = [];
  const slots = [];
  const addText = (value) => {
    const text = textOf(value);
    if (text) blocks.push({ type: 'text', text });
  };
  for (const c of components) {
    const type = c['@ctype'];
    if (type === 'documentTitle') title = textOf(c.title).replace(/\s+/g, ' ').slice(0, 100);
    else if (isImage(c) || type === 'video' || type === 'placesMap') {
      if (isImage(c) && !imagesOf(c).every((image) => image.src?.startsWith('https://'))) return { errorCode: 'UPLOADING' };
      slots.push(c);
      blocks.push({ type: 'photo', n: slots.length });
      addText([c.caption, c.images?.map((image) => image.caption)]);
    } else if (type === 'text' || type === 'sectionTitle' || type === 'quotation') addText(c);
    else if (type !== 'horizontalLine') skipped++;
  }
  return blocks.length ? { title, blocks, slots, skipped } : { errorCode: 'EMPTY' };
}

const ALLOWED = ['documentTitle', 'text', 'sectionTitle', 'quotation', 'horizontalLine'];

/** 서버가 만든 문서의 사진 자리(mcpPhoto)를 네이버 원본으로 바꾼다. 모르는 요소나 없는 번호가 있으면 null */
export function fillPhotos(model, slots, newId) {
  const components = model?.document?.components;
  if (!Array.isArray(components)) return null;
  const filled = components.map((c) => {
    if (c['@ctype'] !== 'mcpPhoto') return ALLOWED.includes(c['@ctype']) ? c : null;
    const slot = slots[c.n - 1];
    return slot ? JSON.parse(JSON.stringify(slot).replace(/"id":"SE-[^"]+"/g, () => `"id":"${newId()}"`)) : null;
  });
  return filled.includes(null) ? null : { ...model, document: { ...model.document, components: filled } };
}

/** 임시저장 응답. 200이어도 실패가 담겨 올 수 있다 */
export function classifySave(status, body) {
  try {
    const json = JSON.parse(body);
    if (status === 200 && json.isSuccess === true) return { ok: true, logNo: json.result?.logNo };
  } catch { /* JSON이 아니면 실패로 본다 */ }
  return { ok: false, errorCode: 'NAVER_REJECTED' };
}

/** 글쓰기 화면 주소에서 블로그 아이디를 찾는다 */
export function blogIdOf(url) {
  const { hostname, searchParams, pathname } = new URL(url);
  if (hostname !== 'blog.naver.com') return undefined;
  return searchParams.get('blogId') ?? pathname.match(/^\/([\w-]+)\/postwrite/i)?.[1];
}
