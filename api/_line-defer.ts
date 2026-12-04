/**
 * 하루 1통 한도에 밀린 저니 메시지를 버리지 않고 미뤄 보내기 (#338)
 *
 * 예전: 같은 날 두 저니가 한 사람을 두고 겹치면 뒤에 도는 저니는 그냥 사라졌다.
 *       저니 창이 하루 안팎이라, 다음 날이면 그 사람은 이미 창 밖이다.
 * 지금: 하루 한도(`day`)에 걸린 대상은 `line_defer` 로 적어 둔다. 저니는 창을 「유예 시간」만큼
 *       더 열되, **적어 둔 대상만** 그 연장 구간에서 다시 줍는다. 그래서 켜는 순간 옛날 사람이
 *       쏟아지는 일은 없다.
 *
 * 주 2통·월 6통 한도에 걸린 사람은 미루지 않는다 — 이미 충분히 받은 사람이다.
 * `line_send` 와 이벤트 이름이 달라 빈도 제한 계산에 들어가지 않는다.
 */
import { supabase } from './line-campaign.js';

export const DEFER_EVENT = 'line_defer';

/** 미룬 기록을 몇 시간까지 보나. 가장 긴 유예(72시간)보다 넉넉히 */
const DEFER_LOOKBACK_H = 96;

/** 이 저니에서 미뤄 둔 대상(ref) */
export async function loadDeferred(journey: string, now = Date.now()): Promise<Set<string>> {
  const db = supabase();
  if (!db) return new Set();
  const since = new Date(now - DEFER_LOOKBACK_H * 3600_000).toISOString();
  const set = new Set<string>();
  for (let from = 0; from < 20_000; from += 1000) {
    const { data, error } = await db
      .from('events')
      .select('properties')
      .eq('event_type', DEFER_EVENT)
      .eq('properties->>journey', journey)
      .gte('created_at', since)
      .range(from, from + 999);
    // 못 읽으면 연장 구간을 안 쓸 뿐이다(예전 동작). 발송을 막지 않는다.
    if (error) {
      console.error('[LINE Defer] 미룬 기록 조회 실패:', error.message);
      return set;
    }
    for (const row of (data ?? []) as { properties: { ref?: string } | null }[]) {
      if (row.properties?.ref) set.add(row.properties.ref);
    }
    if (!data || data.length < 1000) break;
  }
  return set;
}

/** 하루 한도에 밀린 대상을 적는다. 이미 적힌 ref 는 다시 적지 않는다. */
export async function recordDefers(
  journey: string,
  items: { userId: string; ref: string }[],
  already: Set<string>,
): Promise<void> {
  const rows = items
    .filter((i) => !already.has(i.ref))
    .map((i) => ({
      event_type: DEFER_EVENT,
      session_id: `line:${i.userId}`,
      properties: { journey, ref: i.ref, reason: 'day' },
      page_path: `/journey/${journey}`,
      referrer: null,
    }));
  if (rows.length === 0) return;
  const db = supabase();
  if (!db) return;
  const { error } = await db.from('events').insert(rows);
  if (error) console.error('[LINE Defer] 미룬 기록 저장 실패:', error.message);
}

/** 창 판정: 원래 창 안이거나, 미뤄 둔 대상이면 유예 시간까지 */
export function inWindowWithGrace(
  ageH: number,
  minH: number,
  maxH: number,
  graceH: number,
  deferred: boolean,
): boolean {
  if (ageH < minH) return false;
  if (ageH < maxH) return true;
  return deferred && ageH < maxH + graceH;
}
