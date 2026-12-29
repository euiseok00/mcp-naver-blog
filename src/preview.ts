import type { Block } from './document.js';
import type { Draft } from './drafts.js';
import type { Job } from './jobs.js';

const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

function page(title: string, body: string): string {
  return `<!DOCTYPE html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
body{max-width:700px;margin:2rem auto;padding:0 1rem;font-family:sans-serif;line-height:1.8;color:#222}
#save-slot{position:sticky;top:0;padding:1rem;margin-bottom:1.5rem;background:#f3f4f6;border-radius:8px}
article p{margin:0;min-height:1.8em;overflow-wrap:anywhere}
figure{margin:1.5rem 0;display:flex;flex-wrap:wrap;gap:4px}
img{max-width:100%;height:auto}
figure img:not(:only-of-type){max-width:49%}
figcaption{width:100%;font-size:.85rem;color:#555}
.box{padding:2rem 1rem;width:100%;text-align:center;background:#f3f4f6;border:1px dashed #999}
blockquote{margin:1.5rem 0;padding:0 1rem;border-left:4px solid #999}
</style>
</head>
<body>
${body}
</body>
</html>`;
}

function photoHtml(n: number, draft: Draft): string {
  const photo = draft.photos[n - 1]!;
  const box = (text: string) => `<figure><div class="box">사진 ${n} (${escapeHtml(text)})</div></figure>`;
  if (photo.kind === 'map') return box(`지도: ${photo.label}`);
  if (!photo.images) return box(photo.kind === 'video' ? '동영상' : 'AI에게 보여 주지 않음');
  const note = photo.kind === 'video' ? '동영상' : photo.kind === 'gif' ? '움직이는 GIF' : '';
  // parseDraft가 base64 글자만 통과시킨다
  const images = photo.images.map((data) => `<img src="data:image/jpeg;base64,${data}" alt="사진 ${n}">`).join('');
  return `<figure>${images}${note && `<figcaption>${note} (첫 장면만 표시)</figcaption>`}</figure>`;
}

function blockHtml(block: Block, draft: Draft): string {
  const lines = (values: string[]) => values.map((line) => `<p>${escapeHtml(line)}</p>`).join('');
  switch (block.type) {
    case 'text': return lines(block.lines);
    case 'heading': return `<h2>${escapeHtml(block.text)}</h2>`;
    case 'quote': return `<blockquote>${lines(block.lines)}</blockquote>`;
    case 'divider': return '<hr>';
    case 'photo': return photoHtml(block.n, draft);
  }
}

export function previewPage(job: Job, draft: Draft): string {
  return page(job.title, `<div id="save-slot" role="status" aria-live="polite" data-draft-id="${escapeHtml(draft.draftId)}">초안을 보낸 Chrome에서 이 페이지를 여세요. 확장 프로그램이 있으면 여기에 저장 버튼이 나옵니다.</div>
<p role="note">이 글은 AI 채팅에서 만들어졌으며, 서비스 운영자가 작성하거나 검토하지 않았습니다. 이 페이지는 비밀번호나 결제 정보를 요구하지 않습니다. 실제 네이버 블로그와 모양이 다를 수 있습니다. 발행 전에 네이버의 AI 활용 표기를 확인하세요.</p>
${job.missing.length ? `<p role="note"><strong>빠진 사진: ${job.missing.join(', ')}</strong> (초안에는 있지만 이 글에는 없습니다)</p>\n` : ''}<h1>${escapeHtml(job.title)}</h1>
<article>${job.blocks.map((block) => blockHtml(block, draft)).join('\n')}</article>`);
}

export const expiredPage = () =>
  page('링크 만료', '<p role="alert">링크가 만료되었거나 이미 저장되었습니다. 확장 프로그램에서 초안을 다시 보내세요.</p>');
