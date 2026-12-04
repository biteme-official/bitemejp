/**
 * /api/line-block-check — 자동 발송을 받은 사람이 7일 안에 차단했는지 저니별로 잰다.
 *
 * 왜 필요한가: LINE 은 앱 푸시보다 무겁다(대화방에 쌓이고, 차단 한 번이면 주문·배송 알림까지
 * 영영 못 보낸다). 저니를 늘리기 전에 「어느 저니가 차단을 부르는가」를 숫자로 봐야 한다.
 * LINE 매니저 통계는 날짜별 전체 차단 수만 줘서 어떤 메시지 탓인지 알 수 없다.
 *
 * 왜 웹훅이 아닌가: 차단(unfollow)은 원래 웹훅으로 오지만, 이 채널의 웹훅 주소는 이미 다른
 * CS 서버가 쓰고 있다. 웹훅 주소는 채널당 하나뿐이라 바꾸면 CS 가 끊긴다. 그래서 건드리지 않는다.
 *
 * 대신 이렇게 잰다:
 *   1. 실제로 닿은(delivery ≠ not-friend) 마케팅 발송 중 7~10일 전 것을 고른다.
 *   2. 받은 사람의 프로필을 조회한다(`GET /v2/bot/profile/{userId}`).
 *      200 = 아직 친구 · 404 = 차단(또는 친구 삭제·LINE 탈퇴). 받을 땐 친구였으니 그 사이에 떠난 것.
 *   3. 결과를 `line_block_check` 한 줄로 남긴다(발송 한 건당 한 번).
 *
 * ⚠️ 한계 — 화면에 같이 적을 것:
 *   - 7일 안에 두 저니를 받고 차단하면 두 저니 모두 「차단」으로 센다(어느 쪽 탓인지 모름).
 *   - 매니저에서 보낸 단체 발송은 기록이 없어 여기 안 잡힌다. 그 주에 단체 발송이 있었다면 섞여 있다.
 *   - 기준선은 친구 전체의 같은 7일 차단 증가율(인사이트). 저니 비율이 이보다 확실히 높을 때만 의심한다.
 *
 * 사람에게 아무것도 보내지 않는다. 읽기(프로필 조회)와 기록만 한다.
 *   - 크론(매일 1회) · `?dryRun=1` 은 조회만 하고 기록하지 않는다
 *   - `?view=stats` 저니별 집계(최근 60일 확인분) + 기준선
 */
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { SEND_EVENT, lineToken, supabase, type Db } from './line-campaign.js';

export const CHECK_EVENT = 'line_block_check';

/** 발송 뒤 며칠째에 확인하나. 창을 7~10일로 두는 건 하루 이틀 크론이 빠져도 다시 줍기 위해서다 */
const CHECK_AFTER_DAYS = 7;
const CHECK_UNTIL_DAYS = 10;
/** 한 번에 확인하는 최대 건수. 하루 발송이 100통 안팎이라 넉넉하다. 남으면 다음 날 이어서 */
const MAX_CHECKS = 1500;
const CONCURRENCY = 8;
const DAY = 86_400_000;

interface SendRow {
  id: number | string;
  created_at: string;
  session_id: string | null;
  properties: { journey?: string; campaignId?: string; kind?: string; delivery?: string; name?: string } | null;
}

export type ProfileStatus = 'friend' | 'gone' | 'unknown';

/** 404 만 「떠남」으로 본다. 그 밖의 실패(429·5xx)는 판단하지 않고 다음 날 다시 본다 */
export function statusFromHttp(status: number): ProfileStatus {
  if (status === 200) return 'friend';
  if (status === 404) return 'gone';
  return 'unknown';
}

async function profileStatus(userId: string): Promise<ProfileStatus> {
  try {
    const res = await fetch(`https://api.line.me/v2/bot/profile/${encodeURIComponent(userId)}`, {
      headers: { Authorization: `Bearer ${lineToken()}` },
    });
    return statusFromHttp(res.status);
  } catch {
    return 'unknown';
  }
}

/** 저니 이름 — 저니면 journey, 손으로 보낸 묶음 발송이면 campaignId */
export function groupKey(p: SendRow['properties']): string {
  return p?.journey || p?.campaignId || 'unknown';
}

/** 확인 대상인가: 마케팅 · 실제로 닿음 · LINE 사용자 */
export function isCheckable(row: SendRow): boolean {
  const p = row.properties;
  if (!p || p.kind !== 'marketing') return false;
  if (p.delivery === 'not-friend') return false;
  return !!row.session_id?.startsWith('line:');
}

async function pageAll<T>(fetchPage: (from: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; from < 50_000; from += 1000) {
    const { data, error } = await fetchPage(from);
    if (error) throw new Error(error.message);
    out.push(...(data ?? []));
    if (!data || data.length < 1000) break;
  }
  return out;
}

async function loadDue(db: Db, now: number): Promise<SendRow[]> {
  const from = new Date(now - CHECK_UNTIL_DAYS * DAY).toISOString();
  const to = new Date(now - CHECK_AFTER_DAYS * DAY).toISOString();
  const sends = await pageAll<SendRow>((f) =>
    db
      .from('events')
      .select('id, created_at, session_id, properties')
      .eq('event_type', SEND_EVENT)
      .gte('created_at', from)
      .lt('created_at', to)
      .order('created_at', { ascending: true })
      .range(f, f + 999),
  );
  const checkable = sends.filter(isCheckable);
  if (checkable.length === 0) return [];

  // 이미 확인한 발송은 건너뛴다. 확인 기록은 발송보다 늦게 생기므로 발송 창 시작부터 읽으면 된다.
  const done = await pageAll<{ properties: { sendId?: string } | null }>((f) =>
    db
      .from('events')
      .select('properties')
      .eq('event_type', CHECK_EVENT)
      .gte('created_at', from)
      .range(f, f + 999),
  );
  const doneIds = new Set(done.map((d) => String(d.properties?.sendId ?? '')));
  return checkable.filter((s) => !doneIds.has(String(s.id))).slice(0, MAX_CHECKS);
}

async function runChecks(db: Db, due: SendRow[], dryRun: boolean) {
  // 같은 사람은 한 번만 조회한다(같은 날 확인하는 발송이 여럿일 수 있음)
  const users = [...new Set(due.map((s) => s.session_id!.slice(5)))];
  const status = new Map<string, ProfileStatus>();
  for (let i = 0; i < users.length; i += CONCURRENCY) {
    const batch = users.slice(i, i + CONCURRENCY);
    const got = await Promise.all(batch.map(profileStatus));
    batch.forEach((u, j) => status.set(u, got[j]));
  }

  const rows = due
    .map((s) => ({ s, st: status.get(s.session_id!.slice(5)) ?? 'unknown' }))
    .filter((x) => x.st !== 'unknown')
    .map(({ s, st }) => ({
      event_type: CHECK_EVENT,
      session_id: s.session_id,
      properties: {
        sendId: String(s.id),
        journey: groupKey(s.properties),
        name: s.properties?.name ?? null,
        sentAt: s.created_at,
        afterDays: CHECK_AFTER_DAYS,
        blocked: st === 'gone',
      },
      page_path: '/journey/block-check',
      referrer: null,
    }));

  if (!dryRun && rows.length > 0) {
    for (let i = 0; i < rows.length; i += 500) {
      const { error } = await db.from('events').insert(rows.slice(i, i + 500));
      if (error) throw new Error(`확인 기록 실패: ${error.message}`);
    }
  }
  const unknown = due.length - rows.length;
  const blocked = rows.filter((r) => r.properties.blocked).length;
  return { due: due.length, users: users.length, recorded: dryRun ? 0 : rows.length, blocked, unknown };
}

export interface JourneyStat {
  journey: string;
  name: string | null;
  checked: number;
  blocked: number;
  rate: number;
}

export function summarize(checks: { properties: { journey?: string; name?: string | null; blocked?: boolean } | null }[]): JourneyStat[] {
  const m = new Map<string, JourneyStat>();
  for (const c of checks) {
    const p = c.properties;
    if (!p?.journey) continue;
    const s = m.get(p.journey) ?? { journey: p.journey, name: p.name ?? null, checked: 0, blocked: 0, rate: 0 };
    s.checked += 1;
    if (p.blocked) s.blocked += 1;
    m.set(p.journey, s);
  }
  return [...m.values()]
    .map((s) => ({ ...s, rate: s.checked ? s.blocked / s.checked : 0 }))
    .sort((a, b) => b.checked - a.checked);
}

/** 기준선: 친구 전체가 최근 7일 동안 차단으로 늘어난 비율(LINE 인사이트, 2~3일 늦게 확정) */
async function baseline(now: number): Promise<{ from: string; to: string; blocksAdded: number; followers: number; rate: number } | null> {
  const ymd = (ms: number) => new Date(ms + 9 * 3600_000).toISOString().slice(0, 10).replace(/-/g, '');
  const get = async (d: string) => {
    const res = await fetch(`https://api.line.me/v2/bot/insight/followers?date=${d}`, {
      headers: { Authorization: `Bearer ${lineToken()}` },
    });
    if (!res.ok) return null;
    const j = (await res.json()) as { status?: string; followers?: number; blocks?: number };
    return j.status === 'ready' && typeof j.blocks === 'number' && typeof j.followers === 'number' ? j : null;
  };
  for (const back of [3, 4, 5]) {
    const end = ymd(now - back * DAY);
    const start = ymd(now - (back + 7) * DAY);
    const [a, b] = await Promise.all([get(start), get(end)]);
    if (a && b) {
      const blocksAdded = b.blocks! - a.blocks!;
      return { from: start, to: end, blocksAdded, followers: b.followers!, rate: b.followers! ? blocksAdded / b.followers! : 0 };
    }
  }
  return null;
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

  try {
    if (req.query.view === 'stats') {
      const since = new Date(now - 60 * DAY).toISOString();
      const checks = await pageAll<{ properties: { journey?: string; name?: string | null; blocked?: boolean } | null }>((f) =>
        db.from('events').select('properties').eq('event_type', CHECK_EVENT).gte('created_at', since).range(f, f + 999),
      );
      return res.status(200).json({
        afterDays: CHECK_AFTER_DAYS,
        journeys: summarize(checks),
        baseline: await baseline(now).catch(() => null),
        note: '7일 안에 두 저니를 받고 차단하면 둘 다 차단으로 셉니다. 매니저 단체 발송은 기록이 없어 섞여 있을 수 있습니다.',
      });
    }

    const dryRun = req.query.dryRun === '1' || req.query.dryRun === 'true';
    const due = await loadDue(db, now);
    const result = await runChecks(db, due, dryRun);
    console.log('[LINE BlockCheck]', JSON.stringify({ dryRun, ...result }));
    return res.status(200).json({ ok: true, dryRun, ...result });
  } catch (e) {
    console.error('[LINE BlockCheck] 🔴', e);
    return res.status(500).json({ error: String(e) });
  }
}
