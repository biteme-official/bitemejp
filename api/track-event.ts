import type { VercelRequest, VercelResponse } from '@vercel/node';
import { createClient } from '@supabase/supabase-js';
import { verifyLineSession } from './_line-session.js';

/**
 * 로그인 고객의 행동을 LINE 고객과 잇는 키. 서버가 서명된 토큰에서 꺼낸 값만 여기에 들어간다.
 *
 * 🔴 브라우저가 properties 에 같은 이름을 실어 보내면 지운다. 이 값은 앞으로 「상품을 보고 안 담은
 *    사람」 같은 LINE 발송 대상을 고르는 데 쓰이므로, 남의 userId 를 적어 넣으면 그 사람에게
 *    메시지가 나가게 된다.
 */
export const LINE_USER_KEY = 'line_user_id';
export const CUSTOMER_KEY = 'customer_id';

const ALLOWED_ORIGINS = [
  'https://biteme.co.jp',
  'https://www.biteme.co.jp',
  'http://localhost:5173',
];

function getCorsOrigin(req: VercelRequest): string {
  const origin = req.headers.origin || '';
  if (ALLOWED_ORIGINS.includes(origin)) return origin;
  if (/^https:\/\/smart-paw-finder[a-z0-9-]*\.vercel\.app$/.test(origin)) return origin;
  return ALLOWED_ORIGINS[0];
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  const corsOrigin = getCorsOrigin(req);
  res.setHeader('Access-Control-Allow-Origin', corsOrigin);
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const { event_type, session_id, properties, page_path, referrer, lineSessionToken } = req.body ?? {};
  if (!event_type || typeof event_type !== 'string') {
    return res.status(400).json({ error: 'event_type required' });
  }
  if (!session_id || typeof session_id !== 'string') {
    return res.status(400).json({ error: 'session_id required' });
  }

  const supabase = createClient(
    process.env.SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!
  );

  const props: Record<string, unknown> =
    typeof properties === 'object' && properties !== null && !Array.isArray(properties) ? { ...properties } : {};
  delete props[LINE_USER_KEY];
  delete props[CUSTOMER_KEY];

  // 로그인 고객이면 누구의 행동인지 붙인다. 토큰이 없거나 틀리면 예전처럼 익명으로 남긴다 —
  // 기록 자체를 거절하면 비로그인 방문 통계까지 깨진다.
  // session_id 는 그대로 브라우저 탭 번호로 둔다. 바꾸면 기존 방문·퍼널 집계가 달라진다.
  const session = verifyLineSession(lineSessionToken, process.env.LINE_CHANNEL_SECRET);
  if (session) {
    props[LINE_USER_KEY] = session.lineUserId;
    if (session.customerId) props[CUSTOMER_KEY] = session.customerId;
  }

  const { error } = await supabase.from('events').insert({
    event_type,
    session_id,
    properties: props,
    page_path: page_path ?? null,
    referrer: referrer ?? null,
  });

  if (error) {
    console.error('[track-event]', error);
    return res.status(500).json({ error: 'Failed to track' });
  }

  return res.status(200).json({ ok: true });
}
