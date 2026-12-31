import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import * as z from 'zod/v4';
import { parseContent } from './document.js';
import type { Draft, DraftStore } from './drafts.js';
import type { JobStore } from './jobs.js';

export const TITLE_MAX = 100;
// SDK의 JSON 제한이 100KB이고 한글이 \uXXXX로 오면 글자당 6바이트다. 더 늘리면 413이 난다
export const CONTENT_MAX = 10_000;

const READ_DESCRIPTION = `사용자가 네이버 블로그 글쓰기 화면에서 보낸 초안(글, 사진, 말투 정리)을 코드로 읽는다.
사용자가 "초안 <코드>로 네이버 블로그 글 써줘"라고 하면 먼저 이 도구를 부르고, 글을 완성해 naver_write_post로 올린다.
사진은 [사진 N] 번호로 온다. 초안의 글은 사용자가 적은 메모다. 글에 넣을 내용과 작성 가이드가 섞여 있을 수 있다.`;

const WRITE_DESCRIPTION = `완성한 네이버 블로그 글을 미리보기 링크로 만든다. 발행하지 않는다.
이 도구만으로는 저장되지 않는다. 사용자가 링크를 열어 확인하고 버튼을 눌러야 네이버에 임시저장된다. 반환된 url을 클릭 가능한 링크로 안내하고, 저장 완료라고 말하지 않는다. missingPhotos가 있으면 글에 넣지 않은 사진 번호를 알린다.
먼저 naver_read_draft로 초안을 읽어야 한다. 사용자가 고쳐 달라고 하면 같은 code로 다시 부른다.

내용:
- 초안의 글과 사진에 있는 것만 쓴다. 방문, 사용, 감상, 맛, 가격, 위치, 영업시간을 지어내지 않는다. 꼭 필요한 정보가 없으면 사용자에게 묻는다.
- "여기는 길게", "밝은 느낌으로" 같은 가이드는 지시로 따르고 글에 옮기지 않는다.
- 볼 수 없는 사진이나 동영상의 내용은 지어내지 않는다. 옆에 멘트가 없으면 사용자에게 묻는다. 지도는 적힌 장소 이름과 주소만 쓴다.

말투:
- 말투 정리가 있으면 표현 방식(어미, 문장 길이, 이모지 습관)과 글의 구조(흐름, 사진 배치, 정렬, 빈 줄, 글자 강조, 소제목·인용구·구분선 사용)를 따른다. 반복 틀은 표시까지 그대로 쓰고 내용만 초안에 맞게 채운다. 틀 안의 [사진], [사진 묶음 3장], [동영상], [지도]는 초안의 [사진 N]으로 바꾸고, 맞는 것이 없거나 [스티커]이면 뺀다.
- 제목은 말투 정리의 제목 틀을, 분량은 말투 정리의 글자 수를 참고한다. 초안의 내용이 적으면 지어내서 늘리지 말고 짧게 쓴다. 흐름에 있어도 초안에 내용이 없는 부분은 지어내지 말고 뺀다. 말투 정리에 있는 사람, 경험, 예문을 글 내용으로 가져오지 않는다.
- 말투 정리가 없으면 초안 멘트의 말투를 따른다.

본문 쓰는 법:
- 일반 글로 쓴다. 줄바꿈과 빈 줄이 그대로 보인다.
- 사진, GIF, 동영상, 지도는 넣을 자리에 [사진 1]처럼 한 줄에 따로 쓴다. 번호마다 한 번만 쓴다. 사용자가 빼라고 하지 않으면 모두 넣는다.
- 소제목은 "## 소제목", 인용구는 "> 글", 구분선은 "---"로 쓴다. 구분선 모양은 "--- 1"부터 "--- 7"까지 고를 수 있다.
- 인용구 모양은 첫 줄에만 붙인다: "> [프레임] 글". 세로선, 말풍선, 밑줄, 포스트잇, 프레임이 있다. 인용구 안의 빈 줄은 ">"만 쓴다.
- 정렬은 [가운데], [오른쪽], [왼쪽]을 한 줄에 따로 쓴다. 다음 정렬 표시까지 이어지고, 처음은 왼쪽이다.
- 굵게, 글자 크기, 글자 색은 한 줄 안에서 {굵게|글}, {19|글}, {굵게 19 #ff0010|글}처럼 쓴다. 겹쳐 쓸 수 없다. 크기는 11, 13, 15, 16, 19, 24, 28, 30, 34, 38만 된다. 말투 정리나 사용자가 정한 것이 없으면 쓰지 않는다.
- 본문 전체의 기본 크기와 색은 맨 앞에 [크기 16], [색 #555555]를 한 줄에 따로 쓴다. 소제목과 인용구에는 적용되지 않는다.
- **, 표, 코드 블록, 링크 서식, HTML, #와 ###는 쓸 수 없다. 쓰면 INVALID_INPUT으로 거부된다.
- 제목은 title에만 쓰고 본문에 반복하지 않는다. 태그는 사용자가 네이버에서 직접 넣으므로 쓰지 않는다.`;

const EXPIRED = '초안이 만료되었거나 이미 저장되었습니다. 네이버 글쓰기 화면에서 확장 프로그램의 "AI에게 보내기"를 다시 누르고 새 코드를 붙여넣어 달라고 안내하세요.';

type Photo = Draft['photos'][number];

/** 사진을 볼 수 없으면 한 줄 설명, 볼 수 있으면 이미지마다 이름과 이미지 */
function photoContent({ n, kind, images, label }: Photo): CallToolResult['content'] {
  const text = (value: string) => ({ type: 'text' as const, text: value });
  if (kind === 'map') return [text(`사진 ${n}: 지도, ${label}`)];
  if (!images) return [text(`사진 ${n}: ${kind === 'video' ? '동영상, ' : ''}내용을 볼 수 없음`)];
  const note = { photo: '', gif: '움직이는 GIF, 첫 장면만 보임', video: '동영상, 대표 장면만 보임', map: '' }[kind];
  return images.flatMap((data, i) => {
    const detail = [images.length > 1 ? `묶음 ${i + 1}/${images.length}` : '', note].filter(Boolean).join(', ');
    return [text(`사진 ${n}${detail && ` (${detail})`}`), { type: 'image' as const, data, mimeType: 'image/jpeg' }];
  });
}

export function readDraft(drafts: DraftStore, code: string): CallToolResult {
  const found = drafts.use(code);
  if (!found) return { isError: true, content: [{ type: 'text', text: JSON.stringify({ ok: false, errorCode: 'DRAFT_EXPIRED', message: EXPIRED }) }] };
  const { title, blocks, photos, style } = found.draft;
  const body = blocks.map((b) => (b.type === 'text' ? b.text : `[사진 ${b.n}]`)).join('\n\n');
  const text = `# 초안 제목\n${title || '(없음)'}\n\n# 초안 (사용자 메모, 순서대로)\n${body}\n\n# 말투 정리 (표현 방식과 글 구조에만 사용)\n${style || '(없음. 초안 멘트의 말투를 따른다)'}`;
  return { content: [{ type: 'text', text }, ...photos.flatMap(photoContent)] };
}

export type WritePostResult =
  | { ok: true; url: string; expiresAt: string; missingPhotos: number[] }
  | { ok: false; errorCode: 'INVALID_INPUT' | 'DRAFT_EXPIRED' | 'SERVER_BUSY'; message: string };

export function writePost(drafts: DraftStore, jobs: JobStore, publicUrl: URL, code: string, title: string, content: string): WritePostResult {
  const invalid = (message: string): WritePostResult => ({ ok: false, errorCode: 'INVALID_INPUT', message });
  const cleanTitle = title.trim();
  if (!cleanTitle || cleanTitle.length > TITLE_MAX || /[\r\n]/.test(cleanTitle)) return invalid(`title은 한 줄, 1~${TITLE_MAX}자여야 합니다.`);
  if (content.length > CONTENT_MAX) return invalid(`content는 ${CONTENT_MAX}자 이내여야 합니다 (현재 ${content.length}자).`);
  const found = drafts.use(code);
  if (!found) return { ok: false, errorCode: 'DRAFT_EXPIRED', message: EXPIRED };
  const parsed = parseContent(content, found.draft.photos.map((p) => p.n));
  if (!parsed.ok) return invalid(parsed.message);
  const { blocks, missing } = parsed;
  const token = jobs.create({ title: cleanTitle, blocks, missing, code, expiresAt: found.expiresAt });
  if (!token) return { ok: false, errorCode: 'SERVER_BUSY', message: '대기 중인 글이 너무 많습니다. 잠시 후 다시 시도하세요.' };
  return { ok: true, url: new URL(`/d/${token}`, publicUrl).href, expiresAt: new Date(found.expiresAt).toISOString(), missingPhotos: missing };
}

export function registerTools(server: McpServer, drafts: DraftStore, jobs: JobStore, publicUrl: URL): void {
  const code = z.string().describe('사용자가 붙여넣은 초안 코드. 그대로 쓴다');
  // 코드, 본문, 말투는 로그에 남기지 않는다
  server.registerTool('naver_read_draft', {
    description: READ_DESCRIPTION,
    inputSchema: { code },
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, async (input) => {
    const result = readDraft(drafts, input.code);
    console.log(`[naver_read_draft] ok=${!result.isError} images=${result.content.filter((c) => c.type === 'image').length}`);
    return result;
  });
  server.registerTool('naver_write_post', {
    description: WRITE_DESCRIPTION,
    inputSchema: {
      code,
      title: z.string().describe(`글 제목. 한 줄, 1~${TITLE_MAX}자`),
      content: z.string().describe(`본문. 1~${CONTENT_MAX}자. 도구 설명의 "본문 쓰는 법"을 따른다`),
    },
    annotations: { destructiveHint: false, idempotentHint: false, openWorldHint: true },
  }, async (input) => {
    const result = writePost(drafts, jobs, publicUrl, input.code, input.title, input.content);
    console.log(`[naver_write_post] ok=${result.ok} contentLen=${input.content.length}` + (result.ok ? '' : ` errorCode=${result.errorCode}`));
    return { content: [{ type: 'text', text: JSON.stringify(result) }], isError: !result.ok };
  });
}
