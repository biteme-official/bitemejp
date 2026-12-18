import { useAuthStore } from '@/stores/authStore';

function getSessionId(): string {
  const key = '_bm_sid';
  let sid = sessionStorage.getItem(key);
  if (!sid) {
    sid = Math.random().toString(36).slice(2) + Date.now().toString(36);
    sessionStorage.setItem(key, sid);
  }
  return sid;
}

/**
 * 로그인 상태면 서명된 세션 토큰을 같이 보낸다. 서버가 검증해 「어느 LINE 고객의 행동인지」를 붙인다
 * (`api/track-event.ts`). userId 를 직접 보내지 않는 이유는 서버가 브라우저 값을 믿지 않기 때문이다.
 */
function getLineSessionToken(): string | undefined {
  return useAuthStore.getState().user?.lineSessionToken || undefined;
}

export function track(eventType: string, properties?: Record<string, unknown>): void {
  fetch('/api/track-event', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      event_type: eventType,
      session_id: getSessionId(),
      properties: properties ?? {},
      page_path: window.location.pathname + window.location.search,
      referrer: document.referrer || null,
      lineSessionToken: getLineSessionToken(),
    }),
  }).catch(() => {});
}
