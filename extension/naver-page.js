// chrome.scripting.executeScript로 네이버 탭에 넣는 함수. 직렬화되어 들어가므로 바깥 변수와 import를 쓸 수 없다.
// 모두 비공식 구조를 쓴다. 네이버 에디터가 바뀌면 여기를 고친다 (2026-12-30 확인).

/** MAIN world, 모든 프레임. 에디터에 열린 글. 에디터가 없는 프레임은 null */
export async function readDocument() {
  const editor = window.SmartEditor?._editors?.blogpc001;
  if (!editor) return null;
  const owner = [editor, ...Object.values(editor)].find((o) => typeof o?.getDocumentData === 'function');
  const data = await owner?.getDocumentData();
  const components = (data?.document ?? data)?.components;
  if (!Array.isArray(components)) return { error: true };
  return { url: location.href, components: JSON.parse(JSON.stringify(components)) };
}

/** 모든 프레임. 에디터가 뜬 프레임의 주소. 아직이면 null */
export function editorUrl() {
  const ready = /write/i.test(location.pathname) && document.querySelector('.se-container, .se-canvas, .se-main-container');
  return ready ? location.href : null;
}

/** 모든 프레임. 열어 둔 블로그 글의 제목과 본문. 글이 없는 프레임과 글쓰기 화면은 null */
export function readPost() {
  // 글 주소(/아이디/글번호)는 아이디에 write가 있어도 읽는다
  if (/write/i.test(location.pathname) && !/^\/[^/]+\/\d+/.test(location.pathname)) return null;
  // shortcut: 한 화면에 글이 여러 개면 첫 글만 읽는다. 목록형 블로그 지원이 필요하면 글을 고르게 한다
  const post = document.querySelector('.se-main-container');
  // 표시는 src/document.ts가 읽는 것과 같다
  const quotes = { quotation_line: '세로선', quotation_bubble: '말풍선', quotation_underline: '밑줄', quotation_postit: '포스트잇', quotation_corner: '프레임' };
  const layoutOf = (c) => c.className.match(/\bse-l-(\w+)/)?.[1] ?? '';
  let align = '왼쪽';
  /** 정렬이 바뀔 때만 [가운데] 같은 줄을 앞에 넣는다 */
  const alignMark = (p) => {
    const next = { center: '가운데', right: '오른쪽' }[getComputedStyle(p).textAlign] ?? '왼쪽';
    if (next === align) return [];
    align = next;
    return [`[${next}]`];
  };
  /** 문단을 글자 모양이 같은 조각으로 나눈다. 글쓴이가 직접 정한 모양만 본다 */
  const runsOf = (p) => {
    const runs = [];
    const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const text = walker.currentNode.data.replace(/\u200b/g, '');
      if (!text) continue;
      const parent = walker.currentNode.parentElement;
      const rgb = parent.closest('span[style*="color"]')?.style.color.match(/^rgb\((\d+), (\d+), (\d+)\)$/);
      const color = rgb ? `#${rgb.slice(1).map((v) => Number(v).toString(16).padStart(2, '0')).join('')}` : '';
      const run = {
        text, bold: Boolean(parent.closest('b, strong')),
        size: parent.closest('[class*="se-fs-"]')?.className.match(/se-fs-fs(\d+)/)?.[1] ?? '',
        color: color === '#000000' ? '' : color,
      };
      const last = runs.at(-1);
      if (last && (!text.trim() || (last.bold === run.bold && last.size === run.size && last.color === run.color))) last.text += text;
      else runs.push(run);
    }
    return runs;
  };
  // 본문에서 가장 많이 쓴 크기와 색은 맨 앞에 한 번만 적고, 다른 것만 {굵게 19 #ff0010|글}로 표시한다
  const bodyRuns = [...post?.querySelectorAll('.se-component.se-text .se-text-paragraph') ?? []].flatMap(runsOf);
  const mostUsed = (key) => {
    const counts = {};
    for (const run of bodyRuns) counts[run[key]] = (counts[run[key]] ?? 0) + run.text.length;
    return Object.entries(counts).sort((a, b) => b[1] - a[1])[0]?.[0] ?? '';
  };
  const base = { size: mostUsed('size'), color: mostUsed('color') };
  const rich = (p, { size, color } = { size: '', color: '' }) => runsOf(p).map((run) => {
    const marks = [run.bold && '굵게', run.size !== size && run.size, run.color !== color && run.color].filter(Boolean);
    return marks.length && run.text.trim() && !/[{}]/.test(run.text) ? `{${marks.join(' ')}|${run.text}}` : run.text;
  }).join('');
  const imagesIn = (c) => c.querySelectorAll('.se-image-resource').length || c.querySelectorAll('img').length;
  const count = (value) => value.replace(/[\s\u200b]/g, '').length;
  const chars = [...post?.querySelectorAll(':is(.se-text, .se-quotation, .se-sectionTitle) .se-text-paragraph') ?? []].reduce((sum, p) => sum + count(p.textContent), 0);
  const photos = [...post?.querySelectorAll('.se-image, .se-imageStrip, .se-imageGroup') ?? []].reduce((sum, c) => sum + imagesIn(c), 0);
  const blocks = [...post?.querySelectorAll('.se-component') ?? []].map((c) => {
    if (c.matches('.se-sticker')) return '[스티커]';
    if (c.matches('.se-image, .se-imageStrip, .se-imageGroup, .se-video')) {
      const caption = c.querySelector('.se-caption')?.textContent.replace(/\u200b/g, '').trim();
      const mark = c.matches('.se-video') ? '[동영상]' : c.matches('.se-image') ? '[사진]' : `[사진 묶음 ${imagesIn(c)}장]`;
      return caption ? `${mark}\n(사진 설명: ${caption})` : mark;
    }
    if (c.matches('.se-placesMap')) return '[지도]';
    if (c.matches('.se-horizontalLine')) return `--- ${layoutOf(c).match(/^line([1-7])$/)?.[1] ?? ''}`.trim();
    if (!c.matches('.se-text, .se-quotation, .se-sectionTitle')) return null;
    const lines = [...c.querySelectorAll('.se-text-paragraph')].map((p) => ({ p, text: p.textContent.replace(/\u200b/g, '') }));
    const first = lines.find(({ text }) => text.trim());
    if (!first) return c.matches('.se-text') ? lines.map(() => '').join('\n') : null;
    if (c.matches('.se-text')) return lines.flatMap(({ p, text }) => [...(text.trim() ? alignMark(p) : []), rich(p, base)]).join('\n');
    const mark = alignMark(first.p);
    if (c.matches('.se-sectionTitle')) return [...mark, ...lines.filter(({ text }) => text.trim()).map(({ p }) => `## ${rich(p)}`)].join('\n');
    const shape = quotes[layoutOf(c)];
    return [...mark, ...lines.map(({ p }, i) => `> ${i === 0 && shape ? `[${shape}] ` : ''}${rich(p)}`.trimEnd())].join('\n');
  }).filter((block) => block !== null); // 빈 문자열은 글쓴이가 넣은 빈 줄이다
  if (base.color) blocks.unshift(`[색 ${base.color}]`);
  if (base.size) blocks.unshift(`[크기 ${base.size}]`);
  // 예전 에디터로 쓴 글이나 구조가 다른 글은 보이는 글자를 그대로 읽는다
  const plain = () => (post ?? document.querySelector('.se_component_wrap.sect_dsc, #postViewArea, .post-view, .post_ct'))?.innerText ?? '';
  const text = (chars ? blocks.join('\n') : plain()).replace(/\u200b/g, '').trim();
  if (!text) return null;
  const title = document.querySelector('.se-title-text')?.textContent || document.title;
  return { title: title.replace(/\u200b/g, '').replace(/\s+/g, ' ').trim().slice(0, 100), text, chars: chars || count(text), ...(chars && { photos }) };
}

/** 에디터 프레임. 임시저장 요청을 한 번 보낸다. 네이버는 이 화면 밖에서 온 요청을 거부한다(403) */
export async function postDraft(blogId, model) {
  const populationParams = {
    configuration: {
      openType: 2, commentYn: true, searchYn: true, sympathyYn: true, scrapType: 2, outSideAllowYn: true,
      twitterPostingYn: false, facebookPostingYn: false, cclYn: false,
    },
    populationMeta: {
      categoryId: 0, logNo: null, directorySeq: 0, directoryDetail: null, mrBlogTalkCode: null,
      postWriteTimeType: 'now', tags: null, moviePanelParticipation: false, greenReviewBannerYn: false,
      continueSaved: false, noticePostYn: false, autoByCategoryYn: false, postLocationSupportYn: false,
      postLocationJson: null, thisDayPostInfo: null, scrapYn: false, autoSaveNo: Date.now(),
    },
    editorSource: btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16)))),
  };
  try {
    const res = await fetch('https://blog.naver.com/RabbitTempPostWrite.naver', {
      method: 'POST',
      credentials: 'include',
      signal: AbortSignal.timeout(20_000),
      body: new URLSearchParams({
        blogId,
        documentModel: JSON.stringify(model),
        mediaResources: JSON.stringify({ image: [], video: [], file: [] }),
        populationParams: JSON.stringify(populationParams),
        productApiVersion: 'v1',
      }),
    });
    return { status: res.status, body: (await res.text()).slice(0, 2000) };
  } catch {
    return { lost: true };
  }
}
