/**
 * /api/line-wishlist — 로그인 고객의 찜 목록을 서버에 남기고 돌려준다.
 *
 * 찜은 그동안 브라우저 localStorage 에만 있어서 기기를 바꾸면 사라졌고, 우리도 볼 수 없었다.
 * 구매 의도가 가장 분명한 신호인데 LINE 저니에 쓸 수 없었다.
 *
 * 저장 방식은 `line-cart` 와 같다 — 목록이 바뀔 때마다 통째로 한 줄(`line_wishlist`)을 남기고,
 * 가장 최근 줄이 지금 목록이다. 빈 목록도 남긴다(「다 지웠다」도 상태다).
 *
 * 요청은 모두 POST 다. 토큰을 URL 에 실으면 접근 로그에 남는다.
 *   { lineSessionToken, action: 'get' }            → { ok, items: WishlistLine[] | null }  (null = 저장된 적 없음)
 *   { lineSessionToken, action: 'save', items }    → { ok, count }
 *
 * 🔴 LINE userId 는 서명된 토큰에서만 꺼낸다. 이 목록은 찜 기반 LINE 발송의 대상이 된다.
 */
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { createClient } from '@supabase/supabase-js';
import { verifyLineSession } from './_line-session.js';

export const WISHLIST_EVENT = 'line_wishlist';

/** 한 사람 목록의 최대 길이. 넘는 건 오래된 것부터 버리지 않고 뒤를 자른다(브라우저가 순서대로 보낸다) */
const MAX_ITEMS = 100;

const ALLOWED_ORIGINS = ['https://biteme.co.jp', 'https://www.biteme.co.jp', 'http://localhost:5173'];

export interface WishlistLine {
  /** gid://shopify/Product/<숫자> */
  productId: string;
  handle: string;
  title: string;
  imageUrl?: string;
  /** 찜할 때의 가격. 「찜한 상품 가격 인하」 판단의 기준값 */
  price: string;
  currencyCode: string;
  /** 찜한 시각(ms). 이 기능 이전에 찜한 것은 없다 */
  addedAt?: number;
}

const PRODUCT_GID = /^gid:\/\/shopify\/Product\/\d+$/;
const HANDLE = /^[\p{L}\p{N}_-]{1,200}$/u;
const PRICE = /^\d{1,9}(\.\d{1,2})?$/;
const CURRENCY = /^[A-Z]{3}$/;

/** 형식이 어긋난 줄만 버린다. 목록 전체를 거절하면 나머지 정상 줄까지 못 남긴다. 같은 상품은 하나만. */
export function sanitizeWishlist(raw: unknown): WishlistLine[] {
  if (!Array.isArray(raw)) return [];
  const out: WishlistLine[] = [];
  const seen = new Set<string>();
  for (const r of raw) {
    if (out.length >= MAX_ITEMS) break;
    if (!r || typeof r !== 'object') continue;
    const { productId, handle, title, imageUrl, price, currencyCode, addedAt } = r as Record<string, unknown>;
    if (typeof productId !== 'string' || !PRODUCT_GID.test(productId) || seen.has(productId)) continue;
    if (typeof handle !== 'string' || !HANDLE.test(handle)) continue;
    const p = typeof price === 'number' ? String(price) : price;
    if (typeof p !== 'string' || !PRICE.test(p)) continue;
    if (typeof currencyCode !== 'string' || !CURRENCY.test(currencyCode)) continue;
    seen.add(productId);
    const line: WishlistLine = {
      productId,
      handle,
      title: typeof title === 'string' ? title.slice(0, 120) : '',
      price: p,
      currencyCode,
    };
    // 이미지는 우리 상점 CDN 주소만 받는다 — 나중에 LINE 메시지에 실릴 수 있다
    if (typeof imageUrl === 'string' && imageUrl.startsWith('https://cdn.shopify.com/') && imageUrl.length <= 500) {
      line.imageUrl = imageUrl;
    }
    const at = Number(addedAt);
    // 미래 시각·말이 안 되는 값은 버린다(브라우저 시계가 틀린 경우 포함 — 하루 여유)
    if (Number.isFinite(at) && at > 1_700_000_000_000 && at <= Date.now() + 86_400_000) line.addedAt = Math.floor(at);
    out.push(line);
  }
  return out;
}

function getCorsOrigin(req: VercelRequest): string {
  const origin = req.headers.origin || '';
  return ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0];
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  res.setHeader('Access-Control-Allow-Origin', getCorsOrigin(req));
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Cache-Control', 'no-store');

  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  // sendBeacon(탭 닫을 때)으로 오면 문자열 body 일 수 있다 — line-cart 와 같은 처리
  let payload: unknown = req.body ?? {};
  if (typeof payload === 'string') {
    try {
      payload = JSON.parse(payload);
    } catch {
      return res.status(400).json({ error: '요청 형식이 올바르지 않습니다' });
    }
  }
  const { lineSessionToken, action, items } = (payload ?? {}) as {
    lineSessionToken?: unknown;
    action?: unknown;
    items?: unknown;
  };

  const session = verifyLineSession(lineSessionToken, process.env.LINE_CHANNEL_SECRET);
  // 세션이 만료됐거나 비로그인. 브라우저는 이 응답을 보고 localStorage 만 쓴다.
  if (!session) return res.status(401).json({ error: 'unauthorized' });

  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return res.status(500).json({ error: 'SUPABASE 미설정' });
  const db = createClient(url, key);
  const sessionId = `line:${session.lineUserId}`;

  if (action === 'get') {
    const { data, error } = await db
      .from('events')
      .select('properties')
      .eq('event_type', WISHLIST_EVENT)
      .eq('session_id', sessionId)
      .order('created_at', { ascending: false })
      .limit(1);
    if (error) {
      console.error('[LINE Wishlist] 조회 실패:', error.message);
      return res.status(500).json({ error: 'Failed to load' });
    }
    const row = (data ?? [])[0] as { properties?: { items?: unknown } } | undefined;
    return res.status(200).json({ ok: true, items: row ? sanitizeWishlist(row.properties?.items) : null });
  }

  if (action === 'save') {
    const lines = sanitizeWishlist(items);
    const { error } = await db.from('events').insert({
      event_type: WISHLIST_EVENT,
      // line-cart·line-send 와 같은 키 규칙 — 저니가 같이 읽는다
      session_id: sessionId,
      properties: {
        items: lines,
        count: lines.length,
        ...(session.customerId ? { customer_id: session.customerId } : {}),
      },
      page_path: null,
      referrer: null,
    });
    if (error) {
      console.error('[LINE Wishlist] 저장 실패:', error.message);
      return res.status(500).json({ error: 'Failed to save' });
    }
    return res.status(200).json({ ok: true, count: lines.length });
  }

  return res.status(400).json({ error: 'action 은 get 또는 save' });
}
