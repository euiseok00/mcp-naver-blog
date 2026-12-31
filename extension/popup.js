import { analysisPrompt, blogIdOf, fitWithin, imagesOf, kindOf, labelOf, toDraft } from './core.js';
import { readDocument, readPost } from './naver-page.js';

const SERVER = new URL(chrome.runtime.getManifest().content_scripts[0].matches[0].replace('*', '')).origin;
const DRAFT_TYPE = 'application/vnd.naver-draft+json';
const DRAFT_KEEP_MS = 24 * 60 * 60_000;
const STYLES_MAX = 20;
const STYLE_LENGTH_MAX = 4000;
const POSTS_MAX = 5;
const IMAGES_MAX = 20;
// 서버 제한 5MB에서 글과 말투 자리를 뺀 값
const IMAGE_BYTES_MAX = 4.7 * 1024 * 1024;
const LONGEST = 1024;
const KIND_NAME = { photo: '사진', gif: 'GIF', video: '동영상', map: '지도' };
const KIND_NOTE = { gif: 'AI는 첫 장면만 봐요', video: 'AI는 대표 장면만 봐요. 어떤 영상인지 초안에 한 줄 적어 주세요' };

const SEND_ERRORS = {
  INVALID_INPUT: '초안을 보낼 수 없습니다. 글이 20,000자를 넘지 않는지 확인하세요.',
  TOO_LARGE: '초안의 용량이 큽니다. 사진을 줄인 뒤 다시 보내세요.',
  SERVER_BUSY: '서버가 붐빕니다. 잠시 후 다시 시도하세요.',
  RATE_LIMITED: '너무 자주 보냈습니다. 1분 뒤 다시 시도하세요.',
};

const $ = (id) => document.getElementById(id);
const say = (text) => {
  $('status').textContent = text;
  if (!matchMedia('(prefers-reduced-motion: reduce)').matches) $('status').animate([{ opacity: 0, transform: 'translateY(8px)' }, {}], 180);
};
const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};
// 남의 글 원문이라 브라우저를 닫으면 지워지는 session에 둔다
const getPosts = async () => (await chrome.storage.session.get('posts')).posts ?? [];
const getStyles = async () => (await chrome.storage.local.get('styles')).styles ?? [];

/** 긴 변 1024px JPEG(base64). GIF는 첫 장면만 남는다 */
async function shrink(src) {
  const url = new URL(src);
  if (url.protocol !== 'https:' || !url.hostname.endsWith('.pstatic.net')) throw new Error('네이버 이미지가 아님');
  const res = await fetch(url, { credentials: 'omit', signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const bitmap = await createImageBitmap(await res.blob());
  const scale = Math.min(1, LONGEST / Math.max(bitmap.width, bitmap.height));
  const canvas = el('canvas', { width: Math.max(1, Math.round(bitmap.width * scale)), height: Math.max(1, Math.round(bitmap.height * scale)) });
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return canvas.toDataURL('image/jpeg', 0.8).split(',')[1];
}

/** AI에게 보여 줄 수 있는 것. 서버 제한 때문에 앞에서부터 20장까지다 */
const visibleSlots = (slots) => fitWithin(slots.map((slot) => (kindOf(slot) === 'map' ? 0 : imagesOf(slot).length)), IMAGES_MAX);

/** 서버로 보낼 사진. 네이버 주소와 파일 이름은 넣지 않는다. 받지 못한 이미지는 null로 보낸다 */
async function photoPayload(slot, n, visible) {
  const kind = kindOf(slot);
  if (kind === 'map') return { n, kind, images: null, label: labelOf(slot) };
  if (!visible) return { n, kind, images: null };
  const sources = kind === 'video' ? [slot.thumbnail?.src] : imagesOf(slot).map((image) => image.src);
  return { n, kind, images: await Promise.all(sources.map(shrink)).catch(() => null) };
}

async function send({ blogId, title, blocks, slots }) {
  const style = (await getStyles()).find((s) => s.id === $('style').value)?.text ?? '';

  say('사진과 영상을 준비하고 있어요. 이 창을 닫지 마세요…');
  const visible = visibleSlots(slots);
  const loaded = await Promise.all(slots.map((slot, i) => photoPayload(slot, i + 1, visible[i])));
  const fits = fitWithin(loaded.map(({ images }) => images?.join('').length ?? 0), IMAGE_BYTES_MAX);
  const photos = loaded.map((photo, i) => (fits[i] ? photo : { ...photo, images: null }));
  const unseen = photos.filter(({ kind, images }) => kind !== 'map' && !images).map(({ n }) => n);
  const draftId = crypto.randomUUID();
  say('보내는 중이에요…');
  const res = await fetch(`${SERVER}/api/drafts`, {
    method: 'POST',
    headers: { 'Content-Type': DRAFT_TYPE },
    body: JSON.stringify({ draftId, title, blocks, photos, style }),
    signal: AbortSignal.timeout(60_000),
  }).catch(() => { throw new Error('서버에 연결하지 못했습니다. 잠시 후 다시 시도하세요.'); });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(SEND_ERRORS[json.errorCode] ?? '보내지 못했습니다. 잠시 후 다시 시도하세요.');

  await chrome.storage.local.set({ [`draft:${draftId}`]: { blogId, slots, savedAt: Date.now() } });
  $('prompt').value = `초안 ${json.code} 로 네이버 블로그 글 써줘`;
  $('result').hidden = false;
  $('result').scrollIntoView({ block: 'nearest' });
  const copied = await navigator.clipboard.writeText($('prompt').value).then(() => true, () => false);
  $('unseen').textContent = unseen.length ? `AI가 보지 못한 사진·영상: ${unseen.join(', ')}번. 채팅에서 어떤 내용인지 알려 주세요.` : '';
  say(copied ? '문구를 복사했어요! 이제 AI 채팅에 붙여넣으세요.' : '복사하지 못했어요. 위 문구를 직접 복사해 주세요.');
  if (!copied) $('prompt').select();
}

function showDraft(draft) {
  $('draft-title').textContent = draft.title || '(제목 없음)';
  $('photo-area').hidden = !draft.slots.length;
  const visible = visibleSlots(draft.slots);
  $('photo-count').textContent = `${draft.slots.length}개`;
  $('photos').replaceChildren(...draft.slots.map((slot, i) => {
    const kind = kindOf(slot);
    const count = imagesOf(slot).length;
    const src = kind === 'video' ? slot.thumbnail?.src : imagesOf(slot)[0].src;
    const image = el('img', { src: src ?? '', alt: '' });
    image.addEventListener('error', () => image.remove());
    const thumb = el('div', { className: `thumb ${kind}` }, ...(kind !== 'map' && src ? [image] : []), el('i', { textContent: i + 1 }));
    const note = kind === 'map' ? labelOf(slot) : visible[i] ? KIND_NOTE[kind] : `${IMAGES_MAX}장이 넘어 AI가 보지 못해요. 새 글에는 들어가요`;
    return el('li', {}, thumb, el('div', {},
      el('b', { textContent: KIND_NAME[kind] + (count > 1 ? ` 묶음 ${count}장` : '') }),
      ...(note ? [el('p', { className: 'note', textContent: note })] : [])));
  }));
  $('skipped').textContent = draft.skipped ? `링크 카드·파일 등 ${draft.skipped}개는 새 글에서 빠져요.` : '';
  $('send').addEventListener('click', async () => {
    $('send').disabled = true;
    $('send').ariaBusy = 'true';
    $('result').hidden = true;
    await send(draft).catch((e) => say(e.message));
    $('send').disabled = false;
    $('send').ariaBusy = 'false';
  });
  $('empty').hidden = true;
  $('draft').hidden = false;
}

// 권한이 없는 주소는 url이 비어 있다
const isBlog = (url) => /^https:\/\/(m\.)?blog\.naver\.com\//.test(url ?? '');

function showTab(name) {
  for (const tab of ['write', 'style']) {
    $(`${tab}-area`).hidden = tab !== name;
    $(`tab-${tab}`).ariaPressed = String(tab === name);
  }
}

/** 지금 탭이 네이버 글쓰기 화면이면 초안을 읽는다 */
async function loadDraft() {
  const guide = (text) => { $('empty-text').textContent = text; };
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!isBlog(tab?.url)) return guide('네이버 글쓰기 화면에서 초안을 연 뒤 이 창을 다시 여세요.');
  const frames = await chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, world: 'MAIN', func: readDocument }).catch(() => []);
  const page = frames.find((f) => f.result)?.result;
  if (!page) {
    guide('네이버 글쓰기 화면에서 초안을 연 뒤 이 창을 다시 여세요. 이미 열었다면 화면이 다 뜬 뒤 다시 여세요.');
    if ((await findPost(tab.id)).post) showTab('style');
    return;
  }
  const blogId = page.url && blogIdOf(page.url);
  if (page.error || !blogId) return guide('초안을 읽지 못했습니다. 네이버 화면이 바뀌었을 수 있습니다. 초안은 그대로 있습니다.');
  const draft = toDraft(page);
  if (draft.errorCode === 'EMPTY') return guide('초안이 비어 있습니다. 사진이나 글을 넣은 뒤 다시 여세요.');
  if (draft.errorCode === 'UPLOADING') return guide('사진이 아직 올라가는 중입니다. 잠시 후 다시 여세요.');
  showDraft({ blogId, ...draft });
}

/** { post } 또는 { error }. 광고 프레임이 늦게 떠도 기다리지 않는다 */
async function findPost(tabId) {
  try {
    const frames = await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, injectImmediately: true, func: readPost });
    return { post: frames.find((f) => f.result)?.result };
  } catch (e) {
    return { error: e.message };
  }
}

/** 담은 글과 지금 할 단계를 표시한다 */
async function showPosts() {
  const posts = await getPosts();
  const { copied } = await chrome.storage.session.get('copied');
  $('posts').replaceChildren(...posts.map((post) => el('li', { textContent: post.title })));
  $('post-count').textContent = `담은 글 ${posts.length}개`;
  $('clear-posts').hidden = !posts.length;
  [...$('dots').children].forEach((dot, i) => dot.classList.toggle('on', i < posts.length));
  const now = copied || editingId ? 2 : posts.length >= 3 ? 1 : 0;
  document.querySelectorAll('.step').forEach((step, i) => {
    step.classList.toggle('done', !editingId && i < now);
    step.classList.toggle('now', i === now);
  });
}

async function addPost() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!isBlog(tab?.url)) return say('네이버 블로그 글이 아니에요. blog.naver.com 글을 연 탭에서 눌러 주세요.');
  const { post, error } = await findPost(tab.id);
  if (error) return say(`이 화면을 읽지 못했어요. 네이버 글을 새로고침한 뒤 다시 눌러 주세요.\n(${error})`);
  if (!post) return say('이 화면에서 글 본문을 찾지 못했어요. 글쓰기 화면이나 목록이 아닌, 글 하나를 연 화면에서 눌러 주세요.');
  const posts = await getPosts();
  if (posts.some((x) => x.text === post.text)) return say('이미 담은 글이에요. 다른 글을 열어 주세요.');
  if (posts.length >= POSTS_MAX) return say(`글은 ${POSTS_MAX}개까지 담을 수 있어요. 2번으로 넘어가세요.`);
  posts.push(post);
  await chrome.storage.session.set({ posts, copied: false });
  await showPosts();
  say(posts.length < 3 ? `담았어요! ${3 - posts.length}개만 더 담아 주세요.` : '담았어요! 이제 2번으로 넘어가도 돼요.');
}

let editingId = null;

function edit(style) {
  editingId = style?.id ?? null;
  $('style-name').value = style?.name ?? '';
  $('style-text').value = style?.text ?? '';
  $('save-title').textContent = style ? `'${style.name}' 수정하기` : 'AI 답변 저장하기';
  $('style-save').textContent = style ? '수정 저장' : '저장';
  $('style-cancel').hidden = !style;
  if (style) $('style-text').focus();
}

async function showStyles() {
  const styles = await getStyles();
  const selected = $('style').value;
  $('style').replaceChildren(new Option('선택 안 함 (초안의 말투로)', ''), ...styles.map((s) => new Option(s.name, s.id)));
  if (styles.some((s) => s.id === selected)) $('style').value = selected;
  $('saved').hidden = !styles.length;
  $('styles').replaceChildren(...styles.map((s) => {
    const editButton = el('button', { type: 'button', className: 'small', textContent: '수정', ariaLabel: `${s.name} 수정` });
    editButton.addEventListener('click', () => { edit(s); void showPosts(); });
    const deleteButton = el('button', { type: 'button', className: 'small', textContent: '삭제', ariaLabel: `${s.name} 삭제` });
    deleteButton.addEventListener('click', async () => {
      if (deleteButton.textContent === '삭제') {
        deleteButton.textContent = '정말 삭제';
        deleteButton.ariaLabel = `${s.name} 정말 삭제`;
        return;
      }
      await chrome.storage.local.set({ styles: (await getStyles()).filter((x) => x.id !== s.id) });
      if (editingId === s.id) edit(null);
      await showStyles();
      await showPosts();
    });
    return el('li', {}, el('span', { textContent: s.name }), editButton, deleteButton);
  }));
}

$('style-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const name = $('style-name').value.trim();
  const text = $('style-text').value.trim();
  if (!name || !text) return say('이름과 말투 정리를 모두 적으세요.');
  // 입력칸에서 막으면 넘친 부분이 말없이 잘린다
  if (text.length > STYLE_LENGTH_MAX) return say(`말투 정리가 ${text.length.toLocaleString()}자예요. AI에게 "${STYLE_LENGTH_MAX.toLocaleString()}자 이내로 줄여 줘"라고 한 뒤 다시 붙여넣어 주세요.`);
  const styles = await getStyles();
  const existing = styles.find((s) => s.id === editingId);
  if (existing) Object.assign(existing, { name, text });
  else if (styles.length >= STYLES_MAX) return say(`말투는 ${STYLES_MAX}개까지 저장할 수 있습니다.`);
  else styles.push({ id: crypto.randomUUID(), name, text });
  await chrome.storage.local.set({ styles });
  // 다음에 만들 말투에 이 블로그의 글이 섞이지 않게 비운다
  if (!existing) await chrome.storage.session.remove(['posts', 'copied']);
  edit(null);
  await showStyles();
  await showPosts();
  $('style').value = existing?.id ?? styles.at(-1).id;
  say(`말투 "${name}"을 저장했어요! 이제 글쓰기에서 고를 수 있어요.`);
});
$('style-cancel').addEventListener('click', () => { edit(null); void showPosts(); });
$('tab-write').addEventListener('click', () => showTab('write'));
$('tab-style').addEventListener('click', () => showTab('style'));
$('add-post').addEventListener('click', () => addPost().catch(() => say('글을 담지 못했습니다. 다시 누르세요.')));
$('clear-posts').addEventListener('click', async () => {
  await chrome.storage.session.remove(['posts', 'copied']);
  await showPosts();
});
$('copy-analysis').addEventListener('click', async () => {
  const posts = await getPosts();
  if (!await navigator.clipboard.writeText(analysisPrompt(posts)).then(() => true, () => false)) return say('복사하지 못했습니다. 다시 누르세요.');
  await chrome.storage.session.set({ copied: true });
  await showPosts();
  say(posts.length ? '복사했어요! AI 채팅에 붙여넣고, 답변을 받으면 3번에 저장하세요.' : '담은 글이 없어 분석 문구만 복사했어요. AI 채팅에 붙여넣고, 글 본문도 직접 붙여넣으세요.');
});
$('accept').addEventListener('click', async () => {
  await chrome.storage.local.set({ noticeAccepted: true });
  $('notice').hidden = true;
  await start();
});

async function start() {
  $('app').hidden = false;
  await showStyles();
  await showPosts();
  await loadDraft();
}

async function dropOldDrafts() {
  const all = await chrome.storage.local.get(null);
  await chrome.storage.local.remove(Object.keys(all).filter((k) => k.startsWith('draft:') && all[k].savedAt < Date.now() - DRAFT_KEEP_MS));
}

await dropOldDrafts();
if ((await chrome.storage.local.get('noticeAccepted')).noticeAccepted) await start();
else $('notice').hidden = false;
