import { classifySave, fillPhotos } from './core.js';

/** 저장 순서만 담당한다. 브라우저 호출은 인자로 받는다. 저장 요청은 한 번만 보낸다. */
export async function saveJob({ draftId, loadDraft, openEditor, claim, post, complete, release, forgetDraft, newId }) {
  const fail = (errorCode) => ({ ok: false, errorCode });
  // 정리가 실패해도 저장 결과는 그대로 알린다. 남은 것은 만료로 지워진다
  const quietly = (work) => work().catch(() => {});

  const draft = await loadDraft(draftId);
  if (!draft) return fail('DRAFT_MISSING');
  const editor = await openEditor();
  if (!editor) return fail('SESSION_EXPIRED');
  if (editor.blogId !== draft.blogId) return fail('WRONG_ACCOUNT');

  const job = await claim();
  if (job.errorCode) return fail(job.errorCode);
  const model = job.draftId === draftId ? fillPhotos(job.documentModel, draft.slots, newId) : null;
  if (!model) {
    await quietly(release);
    return fail('UNKNOWN');
  }

  const sent = await post(draft.blogId, model).catch(() => ({ lost: true }));
  // 저장됐을 수도 있다. 작업을 풀면 같은 글이 두 번 저장될 수 있어 그대로 둔다
  if (sent.lost) return fail('RESULT_UNKNOWN');
  const result = classifySave(sent.status, sent.body);
  if (!result.ok) {
    await quietly(release);
    return result;
  }
  await quietly(complete);
  await quietly(() => forgetDraft(draftId));
  return result;
}
