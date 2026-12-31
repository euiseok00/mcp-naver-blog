import { spansOf, type Block } from './document.js';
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
:root{--green:#03c75a;--deep:#00863b;--line:#e3e8e5;--sub:#5b655f}
*{box-sizing:border-box}
body{margin:0;background:#f4f7f5;border-top:4px solid var(--green);color:#1e2320;font:16px/1.8 "NanumSquare","Nanum Gothic","Apple SD Gothic Neo","Malgun Gothic",sans-serif;word-break:keep-all}
main{max-width:740px;margin:0 auto;padding:16px 16px 60px}
#save-slot{position:sticky;top:10px;z-index:1;padding:14px 18px;background:#fff;border:1px solid var(--green);border-radius:14px;box-shadow:0 4px 16px #0000001a;font-size:15px;line-height:1.6}
#save-slot p{margin:8px 0 0}
#save-slot p:empty{display:none}
#save-slot button{width:100%;padding:12px;font:inherit;font-weight:700;color:#fff;background:var(--deep);border:0;border-radius:10px;cursor:pointer;transition:background .15s,transform .12s}
#save-slot button:hover{background:#00702f}
#save-slot button:active{transform:scale(.99)}
#save-slot button:disabled{opacity:.6;cursor:default;transform:none}
#save-slot button:focus-visible{outline:3px solid #7fe0a9;outline-offset:2px}
#save-slot [aria-busy=true]::before{content:"";display:inline-block;width:14px;height:14px;margin-right:8px;vertical-align:-2px;border:2px solid #fff;border-right-color:transparent;border-radius:50%;animation:spin .8s linear infinite}
#save-slot[data-saved]{background:#e6f9ee}
#save-slot[data-saved]::before{content:"✓ ";color:var(--deep);font-weight:700}
.note{margin:14px 4px;color:var(--sub);font-size:13px;line-height:1.6}
.warn{margin:14px 0;padding:10px 16px;background:#fff6dd;border:1px solid #ecd48a;border-radius:12px;font-size:14px}
.post,.card{padding:32px 28px;background:#fff;border:1px solid var(--line);border-radius:14px}
.card{margin-top:15vh;text-align:center}
h1{margin:0 0 24px;padding-bottom:20px;border-bottom:1px solid var(--line);font-size:28px;line-height:1.4;overflow-wrap:anywhere}
h2{margin:32px 0 8px;font-size:21px;line-height:1.5;overflow-wrap:anywhere}
article p{margin:0;min-height:1.8em;overflow-wrap:anywhere}
figure{margin:24px 0;display:flex;flex-wrap:wrap;gap:4px}
img{max-width:100%;height:auto;border-radius:4px}
figure img:not(:only-of-type){max-width:calc(50% - 2px)}
figcaption{width:100%;font-size:13px;color:var(--sub)}
.box{padding:32px 16px;width:100%;text-align:center;color:var(--sub);background:#f4f7f5;border:1px dashed #a9b4ae;border-radius:10px}
blockquote{margin:24px 0;padding:4px 18px;border-left:4px solid var(--green)}
blockquote.quotation_corner{position:relative;margin:32px 0;padding:36px;border:0}
.quotation_corner::before,.quotation_corner::after{content:"";position:absolute;width:32px;height:32px;border:solid #4a4a4a}
.quotation_corner::before{left:0;top:0;border-width:6px 0 0 6px}
.quotation_corner::after{right:0;bottom:0;border-width:0 6px 6px 0}
blockquote.quotation_bubble{padding:20px;border:1px solid #a9b4ae;border-radius:16px}
blockquote.quotation_underline{padding:12px 0;border:0;border-bottom:2px solid #4a4a4a}
blockquote.quotation_postit{padding:24px;background:#fff9d9;border:0}
.center{text-align:center}
.right{text-align:right}
hr{margin:32px auto;width:40%;border:0;border-top:1px solid #b5beb9}
@media(max-width:500px){.post{padding:24px 18px}h1{font-size:23px}}
@keyframes spin{to{transform:rotate(1turn)}}
@media(prefers-reduced-motion:reduce){*,::before{animation:none!important;transition:none!important}}
</style>
</head>
<body>
<main>
${body}
</main>
</body>
</html>`;
}

function photoHtml(n: number, draft: Draft): string {
  const photo = draft.photos[n - 1]!;
  const box = (text: string) => `<figure><div class="box">사진 ${n} (${escapeHtml(text)})</div></figure>`;
  if (photo.kind === 'map') return box(`지도: ${photo.label}`);
  if (!photo.images) return box(photo.kind === 'video' ? '동영상' : 'AI가 보지 못함');
  const note = photo.kind === 'video' ? '동영상' : photo.kind === 'gif' ? '움직이는 GIF' : '';
  // parseDraft가 base64 글자만 통과시킨다
  const images = photo.images.map((data) => `<img src="data:image/jpeg;base64,${data}" alt="사진 ${n}">`).join('');
  return `<figure>${images}${note && `<figcaption>${note} (첫 장면만 표시)</figcaption>`}</figure>`;
}

// 크기와 색은 parseContent가 정해진 값만 통과시킨다
const richHtml = (line: string) => spansOf(line).map(({ text, bold, size, color }) => {
  const style = [bold && 'font-weight:700', size && `font-size:${size}px`, color && `color:${color}`].filter(Boolean).join(';');
  return style ? `<span style="${style}">${escapeHtml(text)}</span>` : escapeHtml(text);
}).join('');

function blockHtml(block: Block, draft: Draft): string {
  const cls = (...names: (string | undefined)[]) => (names.some(Boolean) ? ` class="${names.filter(Boolean).join(' ')}"` : '');
  const lines = (values: string[]) => values.map((line) => `<p>${richHtml(line)}</p>`).join('');
  switch (block.type) {
    case 'text': return block.align ? `<div${cls(block.align)}>${lines(block.lines)}</div>` : lines(block.lines);
    case 'heading': return `<h2${cls(block.align)}>${richHtml(block.text)}</h2>`;
    case 'quote': return `<blockquote${cls(block.align, block.layout)}>${lines(block.lines)}</blockquote>`;
    case 'divider': return '<hr>';
    case 'photo': return photoHtml(block.n, draft);
  }
}

export function previewPage(job: Job, draft: Draft): string {
  return page(job.title, `<div id="save-slot" role="status" aria-live="polite" data-draft-id="${escapeHtml(draft.draftId)}">초안을 보낸 Chrome에서 이 페이지를 여세요. 확장 프로그램이 있으면 여기에 저장 버튼이 나옵니다.</div>
<p class="note" role="note">이 글은 AI 채팅에서 만들어졌으며, 서비스 운영자가 작성하거나 검토하지 않았습니다. 이 페이지는 비밀번호나 결제 정보를 요구하지 않습니다. 실제 네이버 블로그와 모양이 다를 수 있습니다. 발행 전에 네이버의 AI 활용 표기를 확인하세요.</p>
${job.missing.length ? `<p class="warn" role="note"><strong>빠진 사진·영상: ${job.missing.join(", ")}번</strong> (초안에는 있지만 이 글에는 없습니다)</p>\n` : ''}<div class="post"><h1>${escapeHtml(job.title)}</h1>
<article>${job.blocks.map((block) => blockHtml(block, draft)).join('\n')}</article></div>`);
}

export const expiredPage = () =>
  page('링크 만료', '<p class="card" role="alert">링크가 만료되었거나 이미 저장되었습니다. 확장 프로그램에서 초안을 다시 보내세요.</p>');
