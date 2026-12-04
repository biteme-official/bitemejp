/**
 * /api/line-journey-stats — 자동 발송(저니)별 실제·예상 발송 수 트래킹 (#340)
 *
 * 한 화면에서 보려는 것:
 *   - 켜진 저니: 날짜별 실제 발송 수(닿음/친구 아님) · 하루 한도에 밀려 미룬 수 · 7일 뒤 차단 비율
 *   - 꺼진 저니: 날짜별 「켰다면 보냈을 수」(`line_shadow`, line-journey 가 매시간 기록)
 *   - 앞으로: 최근 7일 하루 평균 → 30일 예상 · 이번 달 LINE 한도 대비 월말 예상
 *   - 같은 사람이 받는 통수: 최근 30일 1인당 평균·최대 (전체 저니·묶음 발송 합산)
 *
 * 읽기만 한다. GET `?days=28`(최대 90) · 인증 ADMIN_SECRET 또는 CRON_SECRET.
 */
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { SEND_EVENT, supabase, type Db } from './line-campaign.js';
import { JOURNEY_NAMES, JOURNEY_ORDER, SHADOW_EVENT, enabledJourneys } from './line-journey.js';
import { DEFER_EVENT } from './_line-defer.js';
import { CHECK_EVENT } from './line-block-check.js';
import { fetchQuotaStatus } from './_line-quota.js';
import { broadcastDays, jstYmd } from './_line-broadcast.js';

const DAY = 86_400_000;

type Row = { session_id: string | null; created_at: string; properties: Record<string, unknown> | null };

async function readAll(db: Db, eventType: string, sinceIso: string): Promise<Row[]> {
  const out: Row[] = [];
  for (let from = 0; from < 100_000; from += 1000) {
    const { data, error } = await db
      .from('events')
      .select('session_id, created_at, properties')
      .eq('event_type', eventType)
      .gte('created_at', sinceIso)
      .order('created_at', { ascending: true })
      .range(from, from + 999);
    if (error) throw new Error(`${eventType} 조회 실패: ${error.message}`);
    out.push(...((data ?? []) as Row[]));
    if (!data || data.length < 1000) break;
  }
  return out;
}

const str = (v: unknown) => (typeof v === 'string' ? v : '');

export interface DailyCell {
  date: string;
  sent: number;
  notFriend: number;
  wouldSend: number;
  deferred: number;
}

export interface JourneyStats {
  journey: string;
  name: string;
  enabled: boolean;
  daily: DailyCell[];
  /** 최근 7일(오늘 제외) 하루 평균 — 켜진 저니는 실제, 꺼진 저니는 예상 */
  perDay7: number;
  /** 최근 7일 하루 평균: 실제 발송 / 「켰다면」 예상 — 켠 직후엔 둘이 섞여 있다 */
  actualPerDay7: number;
  wouldPerDay7: number;
  /** perDay7 × 30 */
  projected30: number;
  /** 최근 30일 받은 사람 수(켜진 저니) */
  recipients30: number;
  block: { checked: number; blocked: number; rate: number | null };
}

/** 날짜별 칸을 만든다. 저니 이름이 없거나 기간 밖인 행은 버린다 — 순수 함수 */
export function buildDaily(
  dates: string[],
  sends: Row[],
  shadows: Row[],
  defers: Row[],
): Map<string, Map<string, DailyCell>> {
  const m = new Map<string, Map<string, DailyCell>>();
  const cell = (j: string, d: string) => {
    if (!m.has(j)) m.set(j, new Map(dates.map((x) => [x, { date: x, sent: 0, notFriend: 0, wouldSend: 0, deferred: 0 }])));
    return m.get(j)!.get(d);
  };
  for (const r of sends) {
    const j = str(r.properties?.journey);
    const c = j ? cell(j, jstYmd(Date.parse(r.created_at))) : undefined;
    if (!c) continue;
    if (r.properties?.delivery === 'not-friend') c.notFriend++;
    else c.sent++;
  }
  for (const r of shadows) {
    const j = str(r.properties?.journey);
    const c = j ? cell(j, jstYmd(Date.parse(r.created_at))) : undefined;
    if (c) c.wouldSend++;
  }
  for (const r of defers) {
    const j = str(r.properties?.journey);
    const c = j ? cell(j, jstYmd(Date.parse(r.created_at))) : undefined;
    if (c) c.deferred++;
  }
  return m;
}

function authorized(req: VercelRequest): boolean {
  const auth = req.headers.authorization;
  if (process.env.ADMIN_SECRET && auth === `Bearer ${process.env.ADMIN_SECRET}`) return true;
  if (process.env.CRON_SECRET && auth === `Bearer ${process.env.CRON_SECRET}`) return true;
  return false;
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (!authorized(req)) return res.status(401).json({ error: 'Unauthorized' });
  const db = supabase();
  if (!db) return res.status(500).json({ error: 'SUPABASE 미설정' });

  const now = Date.now();
  const raw = Number(Array.isArray(req.query.days) ? req.query.days[0] : req.query.days);
  const days = Number.isFinite(raw) && raw >= 7 ? Math.min(90, Math.floor(raw)) : 28;
  // 받은 사람 통계는 30일, 화면 표는 days — 둘 중 긴 쪽만큼 읽는다
  const readDays = Math.max(days, 30) + 1;
  const sinceIso = new Date(now - readDays * DAY).toISOString();

  try {
    const [sendsAll, shadows, defers, checks, quota, bDays] = await Promise.all([
      readAll(db, SEND_EVENT, sinceIso),
      readAll(db, SHADOW_EVENT, sinceIso),
      readAll(db, DEFER_EVENT, sinceIso),
      readAll(db, CHECK_EVENT, new Date(now - 60 * DAY).toISOString()),
      fetchQuotaStatus(now).catch(() => null),
      (async () => {
        const token = process.env.LINE_MESSAGING_CHANNEL_ACCESS_TOKEN;
        return token ? broadcastDays(db, token, now, Math.min(days, 30)) : [];
      })().catch(() => [] as number[]),
    ]);

    const marketing = sendsAll.filter((r) => r.properties?.kind === 'marketing');
    const today = jstYmd(now);
    const dates: string[] = [];
    for (let back = days - 1; back >= 0; back--) dates.push(jstYmd(now - back * DAY));
    const daily = buildDaily(dates, marketing.filter((r) => r.properties?.journey), shadows, defers);

    const on = new Set(enabledJourneys());
    const last7 = dates.filter((d) => d !== today).slice(-7);
    const month30 = now - 30 * DAY;

    const journeys: JourneyStats[] = JOURNEY_ORDER.map((j) => {
      const cells = [...(daily.get(j)?.values() ?? dates.map((d) => ({ date: d, sent: 0, notFriend: 0, wouldSend: 0, deferred: 0 })))];
      const enabled = on.has(j);
      const in7 = cells.filter((c) => last7.includes(c.date));
      const avg = (n: number) => (last7.length ? n / last7.length : 0);
      const actual7 = avg(in7.reduce((s, c) => s + c.sent + c.notFriend, 0));
      const would7 = avg(in7.reduce((s, c) => s + c.wouldSend, 0));
      const perDay7 = enabled ? actual7 : would7;
      const r1 = (n: number) => Math.round(n * 10) / 10;
      const recips = new Set(
        marketing
          .filter((r) => r.properties?.journey === j && Date.parse(r.created_at) >= month30)
          .map((r) => r.session_id ?? ''),
      );
      const js = checks.filter((c) => c.properties?.journey === j);
      const blocked = js.filter((c) => c.properties?.blocked === true).length;
      return {
        journey: j,
        name: JOURNEY_NAMES[j] ?? j,
        enabled,
        daily: cells,
        perDay7: r1(perDay7),
        actualPerDay7: r1(actual7),
        wouldPerDay7: r1(would7),
        projected30: Math.round(perDay7 * 30),
        recipients30: recips.size,
        block: { checked: js.length, blocked, rate: js.length ? blocked / js.length : null },
      };
    });

    // 같은 사람이 받는 통수 — 저니 + 관리자 묶음 발송(마케팅) 합산, 최근 30일
    const perPerson = new Map<string, number>();
    for (const r of marketing) {
      if (Date.parse(r.created_at) < month30 || r.properties?.delivery === 'not-friend') continue;
      const id = r.session_id ?? '';
      perPerson.set(id, (perPerson.get(id) ?? 0) + 1);
    }
    const counts = [...perPerson.values()];
    const dist: Record<string, number> = { '1': 0, '2': 0, '3': 0, '4': 0, '5': 0, '6+': 0 };
    for (const n of counts) dist[n >= 6 ? '6+' : String(n)]++;

    // 이번 달 한도 — 켜진 저니의 하루 평균으로 월말까지 더 쓸 양을 어림한다(전체 발송·주문 알림은 별도)
    const jstNow = new Date(now + 9 * 3600_000);
    const daysInMonth = new Date(Date.UTC(jstNow.getUTCFullYear(), jstNow.getUTCMonth() + 1, 0)).getUTCDate();
    const daysLeft = daysInMonth - jstNow.getUTCDate() + 1;
    const journeyPerDay = journeys.filter((j) => j.enabled).reduce((s, j) => s + j.perDay7, 0);
    const offPerDay = journeys.filter((j) => !j.enabled).reduce((s, j) => s + j.perDay7, 0);

    return res.status(200).json({
      ok: true,
      asOf: new Date(now).toISOString(),
      days,
      dates,
      journeys,
      totals: {
        enabledPerDay: Math.round(journeyPerDay * 10) / 10,
        enabledProjected30: Math.round(journeyPerDay * 30),
        offPerDay: Math.round(offPerDay * 10) / 10,
      },
      perPerson30: {
        recipients: counts.length,
        avg: counts.length ? Math.round((counts.reduce((a, b) => a + b, 0) / counts.length) * 100) / 100 : 0,
        max: counts.length ? Math.max(...counts) : 0,
        dist,
      },
      quota: quota
        ? {
            limit: quota.limit,
            used: quota.used,
            remaining: quota.remaining,
            reserve: quota.reserve,
            daysLeft,
            journeysToMonthEnd: Math.round(journeyPerDay * daysLeft),
          }
        : null,
      managerBroadcastDays: bDays.map((d) => jstYmd(d)),
      note: '꺼진 저니의 예상 수는 실제로 켜면 다른 저니와 하루 한도를 나눠 써서 조금 줄어듭니다. 매니저 발송·주문 알림은 저니 수에 없습니다.',
    });
  } catch (e) {
    console.error('[LINE JourneyStats] 🔴', e);
    return res.status(500).json({ error: String(e) });
  }
}
