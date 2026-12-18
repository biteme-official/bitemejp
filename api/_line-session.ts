/**
 * 서명된 `lineSessionToken` 확인 — `api/line-callback.ts` 의 `signSessionToken` 과 한 쌍.
 *
 * 토큰 본문은 `{ u: LINE userId, c: Shopify 고객 gid | null, e: 만료 ms }` 를 base64url 로 감싼 것이고
 * 뒤에 LINE 채널 시크릿으로 만든 HMAC 이 붙는다.
 *
 * 🔴 브라우저가 보낸 userId 는 절대 믿지 않는다. 이 함수로 꺼낸 값만 쓴다 — 행동 기록과 찜은
 *    LINE 발송의 대상이 되므로, 남의 userId 를 실어 보내면 그 사람에게 메시지가 나가게 된다.
 *
 * (line-cart·line-restock 등 기존 파일에도 같은 함수가 각자 들어 있다. 이번 변경 범위 밖이라 그대로 둔다.)
 */
import { createHmac, timingSafeEqual } from 'crypto';

export interface LineSession {
  lineUserId: string;
  /** gid://shopify/Customer/<숫자>. 연결 전에 발급된 토큰이면 없다 */
  customerId: string | null;
}

export function verifyLineSession(token: unknown, secret: string | undefined): LineSession | null {
  if (!secret || typeof token !== 'string') return null;

  const dot = token.indexOf('.');
  if (dot <= 0) return null;

  const body = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  const expected = createHmac('sha256', secret).update(body).digest('base64url');

  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;

  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (typeof payload?.e !== 'number' || Date.now() > payload.e) return null;
    if (typeof payload?.u !== 'string' || !payload.u) return null;
    const c = typeof payload.c === 'string' && payload.c.startsWith('gid://shopify/Customer/') ? payload.c : null;
    return { lineUserId: payload.u, customerId: c };
  } catch {
    return null;
  }
}
