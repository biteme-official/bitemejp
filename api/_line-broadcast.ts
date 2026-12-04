/**
 * LINE 매니저에서 보낸 전체 발송을 빈도 제한에 넣기 위한 날짜 목록 (#338)
 *
 * 저니·묶음 발송은 `line_send` 에 사람마다 기록이 남지만, 매니저에서 보낸 전체 발송은 남지 않는다.
 * 그래서 전체 발송을 받은 주에도 자동 발송이 주 2통까지 그대로 나갔다.
 *
 * LINE 인사이트 `/v2/bot/insight/message/delivery?date=` 의 `broadcast` 가 그날 매니저 전체 발송 수다.
 * 이 값이 0 보다 큰 날 = 전체 발송한 날로 보고, 그날 친구 전원이 한 통 받은 것으로 센다.
 *
 * 🔴 `/v2/bot/message/delivery/broadcast` 는 쓰지 않는다. 그건 Messaging API 로 보낸 브로드캐스트만 세서
 *    매니저 발송이 있던 날도 0 이 나온다(2026-12-04 실측: 11/10 매니저 전체 발송일이 0).
 *
 * ⚠️ 한계
 *   - 통계는 다음 날 이후 확정된다. **오늘** 보낸 전체 발송은 내일부터 반영된다.
 *   - 매니저 오디언스 발송(`targeting`)은 일부에게만 갔으므로 세지 않는다.
 *   - 발송 뒤에 친구가 된 사람도 받은 것으로 센다(보수적으로).
 *
 * 날짜마다 한 번만 묻는다. 확정된 값은 `line_manager_send_day` 로 남겨 다음부터는 DB 에서 읽는다.
 * 새로 묻는 날짜는 실행 한 번에 `MAX_LOOKUPS` 개까지 — 인사이트 API 는 한꺼번에 많이 물으면 429 를 준다.
 * 같은 실행 안에서 저니마다 다시 묻지 않도록 10분 동안 결과를 기억한다.
 */
import type { Db } from './line-campaign.js';

export const MANAGER_SEND_DAY_EVENT = 'line_manager_send_day';
const MAX_LOOKUPS = 4;
const DAY = 86_400_000;
const MEMO_MS = 10 * 60_000;

/** JST yyyymmdd */
export function jstYmd(ms: number): string {
  return new Date(ms + 9 * 3600_000).toISOString().slice(0, 10).replace(/-/g, '');
}

/** JST 날짜(yyyymmdd)가 시작하는 순간(ms) */
export function jstDayStart(ymd: string): number {
  return Date.parse(`${ymd.slice(0, 4)}-${ymd.slice(4, 6)}-${ymd.slice(6, 8)}T00:00:00+09:00`);
}

let memo: { at: number; days: number[] } | null = null;

/**
 * 최근 `days` 일(오늘 제외) 중 매니저 전체 발송이 있었던 날의 시작 시각(ms) 목록.
 * 무엇이든 실패하면 아는 만큼만 돌려준다 — 이 값 때문에 발송이 멈추면 안 된다.
 */
export async function broadcastDays(db: Db, token: string, now: number, days = 30): Promise<number[]> {
  if (memo && now - memo.at >= 0 && now - memo.at < MEMO_MS) return memo.days;

  const wanted: string[] = [];
  for (let back = 1; back <= days; back++) wanted.push(jstYmd(now - back * DAY));

  const known = new Map<string, number>();
  try {
    const { data } = await db
      .from('events')
      .select('properties')
      .eq('event_type', MANAGER_SEND_DAY_EVENT)
      .gte('created_at', new Date(now - (days + 5) * DAY).toISOString())
      .limit(1000);
    for (const row of (data ?? []) as { properties: { date?: string; broadcast?: number } | null }[]) {
      const p = row.properties;
      if (p?.date && typeof p.broadcast === 'number') known.set(p.date, p.broadcast);
    }
  } catch (e) {
    console.error('[LINE Broadcast] 캐시 조회 실패:', e);
  }

  // 최근 날짜부터 묻는다 — 주간 한도에 걸리는 건 최근 날짜다
  let lookups = 0;
  for (const ymd of wanted) {
    if (known.has(ymd) || lookups >= MAX_LOOKUPS) continue;
    lookups++;
    try {
      const res = await fetch(`https://api.line.me/v2/bot/insight/message/delivery?date=${ymd}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) continue;
      const j = (await res.json()) as { status?: string; broadcast?: number; targeting?: number };
      if (j.status === 'ready') {
        const broadcast = typeof j.broadcast === 'number' ? j.broadcast : 0;
        known.set(ymd, broadcast);
        await db.from('events').insert({
          event_type: MANAGER_SEND_DAY_EVENT,
          session_id: 'system',
          properties: { date: ymd, broadcast, targeting: typeof j.targeting === 'number' ? j.targeting : 0 },
          page_path: '/journey/manager-send-day',
          referrer: null,
        });
      } else if (j.status === 'out_of_service') {
        known.set(ymd, 0); // 통계가 없는 날. 다시 묻지 않는다(기록은 안 남김)
      }
    } catch (e) {
      console.error('[LINE Broadcast] 조회 실패:', ymd, e);
    }
  }

  const result = wanted.filter((d) => (known.get(d) ?? 0) > 0).map(jstDayStart);
  memo = { at: now, days: result };
  return result;
}

/**
 * 전체 발송이 빈도 제한에 더하는 몫.
 *  - 주: 지난 7일 안에 전체 발송이 **한 번이라도** 있었으면 +1 (여러 번이어도 1).
 *    그래서 전체 발송을 받은 주에도 자동 발송 1통은 남는다(주 2통 한도 기준).
 *  - 월: 30일 안의 전체 발송 날 수만큼.
 */
export function broadcastLoad(days: number[], now: number): { week: number; month: number } {
  const week = days.some((d) => now - d <= 7 * DAY) ? 1 : 0;
  const month = days.filter((d) => now - d <= 30 * DAY).length;
  return { week, month };
}
