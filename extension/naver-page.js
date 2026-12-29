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
