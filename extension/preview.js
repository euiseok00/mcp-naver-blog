const slot = document.getElementById('save-slot');
const token = location.pathname.split('/')[2];

const MESSAGES = {
  LINK_EXPIRED: '링크가 만료되었거나 이미 저장되었습니다. 확장 프로그램에서 초안을 다시 보내세요.',
  IN_PROGRESS: '다른 탭에서 저장 중입니다. 1분 뒤 다시 시도하세요.',
  DRAFT_MISSING: '이 브라우저에 초안의 사진 정보가 없습니다. 초안을 보낸 Chrome에서 이 페이지를 열거나 초안을 다시 보내세요.',
  SESSION_EXPIRED: '네이버 글쓰기 화면이 열리지 않았습니다. 열린 탭에서 네이버에 로그인한 뒤 다시 누르세요.',
  WRONG_ACCOUNT: '초안을 보낸 계정과 다른 네이버 계정입니다. 초안을 보낸 계정으로 로그인한 뒤 다시 누르세요.',
  NAVER_REJECTED: '네이버가 저장을 거부했습니다. 잠시 후 다시 시도하세요.',
  RESULT_UNKNOWN: '저장됐는지 확인하지 못했습니다. 다시 누르기 전에 네이버 임시저장 목록에 글이 있는지 먼저 확인하세요.',
  UNKNOWN: '저장하지 못했습니다. 잠시 후 다시 시도하세요.',
};
// 다시 눌러도 소용없거나 두 번 저장될 수 있는 경우
const FINAL = ['LINK_EXPIRED', 'DRAFT_MISSING', 'RESULT_UNKNOWN'];

function showButton() {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = '네이버에 임시저장';
  const status = document.createElement('p');
  status.setAttribute('role', 'alert');
  button.addEventListener('click', async (event) => {
    // 저장은 사용자의 실제 클릭으로만 시작한다
    if (!event.isTrusted) return;
    button.disabled = true;
    button.ariaBusy = 'true';
    status.textContent = '네이버 글쓰기 탭을 열어 저장하고 있습니다. 탭을 닫지 마세요…';
    const result = await chrome.runtime.sendMessage({ kind: 'save', token, draftId: slot.dataset.draftId })
      .catch(() => null) ?? { errorCode: 'RESULT_UNKNOWN' };
    button.ariaBusy = 'false';
    if (result.ok) {
      slot.dataset.saved = '';
      slot.textContent = '임시저장했습니다. 네이버 글쓰기 탭의 임시저장 목록에서 글을 불러와 확인하고 발행하세요. 원래 초안은 그대로 있습니다.';
      return;
    }
    status.textContent = MESSAGES[result.errorCode] ?? MESSAGES.UNKNOWN;
    button.disabled = FINAL.includes(result.errorCode);
  });
  slot.replaceChildren(button, status);
}

// 만료 페이지에는 slot이 없다
if (slot) showButton();
