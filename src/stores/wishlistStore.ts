import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import { track } from '@/lib/track';

export interface WishlistItem {
  productId: string;
  handle: string;
  title: string;
  imageUrl?: string;
  price: string;
  currencyCode: string;
  /** 찜한 시각(ms). 서버 저장(#348) 이전에 찜한 것은 없다 */
  addedAt?: number;
}

interface WishlistStore {
  items: WishlistItem[];
  /** 서버 목록으로 통째로 바꾼다 (wishlistSync 전용 — 행동 기록을 남기지 않는다) */
  replaceAll: (items: WishlistItem[]) => void;
  addItem: (item: WishlistItem) => void;
  removeItem: (productId: string) => void;
  isWishlisted: (productId: string) => boolean;
  toggleItem: (item: WishlistItem) => void;
}

export const useWishlistStore = create<WishlistStore>()(
  persist(
    (set, get) => ({
      items: [],

      replaceAll: (items) => set({ items }),

      addItem: (item) => {
        const { items } = get();
        if (!items.find(i => i.productId === item.productId)) {
          set({ items: [...items, { ...item, addedAt: item.addedAt ?? Date.now() }] });
          track('wishlist_add', { product_id: item.productId, product_title: item.title, price: item.price });
        }
      },

      removeItem: (productId) => {
        const target = get().items.find(i => i.productId === productId);
        if (!target) return;
        set({ items: get().items.filter(i => i.productId !== productId) });
        track('wishlist_remove', { product_id: productId, product_title: target.title });
      },

      isWishlisted: (productId) => {
        return get().items.some(i => i.productId === productId);
      },

      toggleItem: (item) => {
        const { isWishlisted, addItem, removeItem } = get();
        if (isWishlisted(item.productId)) {
          removeItem(item.productId);
        } else {
          addItem(item);
        }
      },
    }),
    {
      name: 'bite-me-wishlist',
      storage: createJSONStorage(() => localStorage),
    }
  )
);
