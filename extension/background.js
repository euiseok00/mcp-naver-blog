import { blogIdOf } from './core.js';
import { editorUrl, postDraft } from './naver-page.js';
import { saveJob } from './save.js';

const WRITE_URL = 'https://blog.naver.com/GoBlogWrite.naver';
const EDITOR_WAIT_MS = 30_000;
const SERVER = new URL(chrome.runtime.getManifest().content_scripts[0].matches[0].replace('*', '')).origin;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** 에디터가 뜬 프레임. 로그인 화면으로 갔거나 시간이 지나면 null */
async function waitEditor(tabId) {
  const deadline = Date.now() + EDITOR_WAIT_MS;
  while (Date.now() < deadline) {
    await sleep(1000);
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (!tab) return null;
    // 접근 권한이 없는 주소(로그인 화면)는 url이 비어 있다
    if (tab.status === 'complete' && !tab.pendingUrl && !tab.url?.startsWith('https://blog.naver.com/')) return null;
    const frames = await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, func: editorUrl }).catch(() => []);
    const frame = frames.find((f) => f.result);
    if (frame) return { frameId: frame.frameId, blogId: blogIdOf(frame.result) };
  }
  return null;
}

async function save({ token, draftId }) {
  const job = (action) => fetch(`${SERVER}/api/jobs/${encodeURIComponent(token)}/${action}`, { method: 'POST', signal: AbortSignal.timeout(15_000) });
  const key = `draft:${draftId}`;
  let tabId;
  let frameId;

  const result = await saveJob({
    draftId,
    newId: () => `SE-${crypto.randomUUID()}`,
    loadDraft: async () => (await chrome.storage.local.get(key))[key],
    openEditor: async () => {
      tabId = (await chrome.tabs.create({ url: WRITE_URL, active: false })).id;
      const editor = await waitEditor(tabId);
      frameId = editor?.frameId;
      return editor;
    },
    claim: async () => {
      const res = await job('claim');
      if (res.ok) return res.json();
      return { errorCode: { 404: 'LINK_EXPIRED', 409: 'IN_PROGRESS' }[res.status] ?? 'UNKNOWN' };
    },
    post: async (blogId, model) => {
      const [frame] = await chrome.scripting.executeScript({ target: { tabId, frameIds: [frameId] }, func: postDraft, args: [blogId, model] });
      return frame?.result ?? { lost: true };
    },
    complete: () => job('complete'),
    release: () => job('release'),
    forgetDraft: () => chrome.storage.local.remove(key),
  }).catch(() => ({ ok: false, errorCode: 'UNKNOWN' }));

  if (tabId !== undefined) {
    const show = () => chrome.tabs.update(tabId, { active: true });
    // 새로고침해야 임시저장 목록에 새 글이 보인다
    const finish = result.ok ? () => chrome.tabs.reload(tabId).then(show)
      : result.errorCode === 'SESSION_EXPIRED' ? show
      : result.errorCode === 'RESULT_UNKNOWN' ? async () => {}
      : () => chrome.tabs.remove(tabId);
    await finish().catch(() => {});
  }
  return result;
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id || !sender.tab || sender.origin !== SERVER) return;
  if (message?.kind !== 'save' || typeof message.token !== 'string' || typeof message.draftId !== 'string') return;
  save(message).then(sendResponse, () => sendResponse({ ok: false, errorCode: 'UNKNOWN' }));
  return true; // 비동기 응답
});
