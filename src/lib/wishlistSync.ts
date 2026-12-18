import { useEffect } from 'react';
import { useAuthStore } from '@/stores/authStore';
import { useWishlistStore, type WishlistItem } from '@/stores/wishlistStore';

/**
 * 로그인 고객의 찜 목록을 서버(`/api/line-wishlist`)와 맞춘다 (#348).
 *
 * 찜은 localStorage 에 그대로 두고(비로그인도 쓰므로), 로그인 상태일 때만 서버에 사본을 남긴다.
 *
 * ── 합치는 규칙 ────────────────────────────────────────────────────────────────
 * `SYNCED_KEY` 에 「이 브라우저 목록 = 마지막으로 서버에 저장된 목록」인 LINE userId 를 적어 둔다.
 *   · 값이 지금 사용자와 같다 → **서버 기준**. 다른 기기에서 지운 찜이 여기서 되살아나지 않는다.
 *   · 다르거나 없다(처음 맞춤·비로그인 중 수정·저장 실패) → **합집합** 후 다시 저장.
 * 찜이 바뀌면 표시를 지우고, 저장에 성공하면 다시 적는다. 그래서 저장 못 한 변경은 다음 로그인 때
 * 합집합으로 살아남는다.
 */

const SYNCED_KEY = 'bite-me-wishlist-synced';
const DEBOUNCE_MS = 2000;

let applyingRemote = false;
let timer: ReturnType<typeof setTimeout> | null = null;
let pending = false;

function token(): string | undefined {
  return useAuthStore.getState().user?.lineSessionToken || undefined;
}

function userId(): string | undefined {
  return useAuthStore.getState().user?.userId || undefined;
}

function readSynced(): string | null {
  try {
    return localStorage.getItem(SYNCED_KEY);
  } catch {
    return null;
  }
}

function writeSynced(uid: string | null): void {
  try {
    if (uid) localStorage.setItem(SYNCED_KEY, uid);
    else localStorage.removeItem(SYNCED_KEY);
  } catch {
    /* 저장 실패해도 찜은 계속 된다 — 다음에 합집합으로 맞춰진다 */
  }
}

async function call<T>(body: Record<string, unknown>): Promise<T | null> {
  try {
    const res = await fetch('/api/line-wishlist', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

async function save(items: WishlistItem[]): Promise<boolean> {
  const t = token();
  const uid = userId();
  if (!t || !uid) return false;
  const r = await call<{ ok: boolean }>({ lineSessionToken: t, action: 'save', items });
  if (r?.ok) {
    // 저장하는 사이에 또 바뀌었으면 표시를 남기지 않는다 — 그 변경은 다음 저장이 맡는다
    if (!pending) writeSynced(uid);
    return true;
  }
  return false;
}

function sameList(a: WishlistItem[], b: WishlistItem[]): boolean {
  if (a.length !== b.length) return false;
  const ids = new Set(a.map((i) => i.productId));
  return b.every((i) => ids.has(i.productId));
}

/** 로그인 직후·앱 첫 화면에서 한 번 부른다. */
export async function pullWishlist(): Promise<void> {
  const t = token();
  const uid = userId();
  if (!t || !uid) return;

  const r = await call<{ ok: boolean; items: WishlistItem[] | null }>({ lineSessionToken: t, action: 'get' });
  if (!r?.ok) return; // 만료·장애 — localStorage 그대로 쓴다
  // 그 사이 로그아웃·계정 전환이 있었으면 버린다
  if (userId() !== uid) return;

  const local = useWishlistStore.getState().items;
  const server = r.items;

  if (server === null) {
    // 서버에 저장된 적 없음 — 이 브라우저 목록을 올린다(비어 있어도 「맞췄다」는 표시는 남긴다)
    if (local.length > 0) await save(local);
    else writeSynced(uid);
    return;
  }

  let next: WishlistItem[];
  if (readSynced() === uid) {
    next = server;
  } else {
    const have = new Set(server.map((i) => i.productId));
    next = [...server, ...local.filter((i) => !have.has(i.productId))];
  }

  if (!sameList(local, next)) {
    applyingRemote = true;
    try {
      useWishlistStore.getState().replaceAll(next);
    } finally {
      applyingRemote = false;
    }
  }
  if (sameList(server, next)) writeSynced(uid);
  else await save(next);
}

function flush(leaving: boolean): void {
  if (!timer) return;
  clearTimeout(timer);
  timer = null;
  pending = false;
  const items = useWishlistStore.getState().items;
  const t = token();
  if (!t) return;
  if (leaving && typeof navigator !== 'undefined' && navigator.sendBeacon) {
    // 탭이 닫히는 중엔 fetch 가 취소된다. 성공 여부를 못 받으니 표시는 지운 채로 둔다(다음엔 합집합)
    const body = JSON.stringify({ lineSessionToken: t, action: 'save', items });
    if (navigator.sendBeacon('/api/line-wishlist', new Blob([body], { type: 'application/json' }))) return;
  }
  void save(items);
}

if (typeof window !== 'undefined') {
  useWishlistStore.subscribe((state, prev) => {
    if (state.items === prev.items || applyingRemote) return;
    // 바뀌었다 = 이 브라우저 목록이 서버와 달라졌다
    writeSynced(null);
    if (!token()) return; // 비로그인 — 다음 로그인 때 합집합으로 올라간다
    pending = true;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => flush(false), DEBOUNCE_MS);
  });

  window.addEventListener('pagehide', () => flush(true));
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flush(true);
  });
}

/** App 최상단에 한 번 둔다. 로그인(사용자 바뀜)마다 서버 목록을 불러와 합친다. */
export function WishlistSync(): null {
  const uid = useAuthStore((s) => s.user?.userId);
  const hasToken = useAuthStore((s) => !!s.user?.lineSessionToken);
  useEffect(() => {
    if (uid && hasToken) void pullWishlist();
  }, [uid, hasToken]);
  return null;
}
