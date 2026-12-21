/**
 * /q/:code — QR 스캔 집계 리다이렉트 (#350). vercel.json 이 /api/qr?code=… 로 넘긴다.
 *
 *   /q/ig, /q/line              기본 QR
 *   /q/ig-popup, /q/line-popup  놓는 곳별 QR — 뒤 이름은 자유(영소문자·숫자·-), 배포 없이 늘릴 수 있다
 *   /q/stats                    스캔 수 화면 (Basic 인증, 비밀번호 = ADMIN_SECRET, 아이디는 아무거나)
 *
 * 🔴 인쇄된 QR 은 고칠 수 없다. 이 주소 형식을 없애거나 바꾸지 말 것. 도착지는 TARGETS 에서 바꾸면 된다.
 *
 * 규칙 (line-click.ts 와 같다)
 *  - 기록은 곁다리다. Supabase 가 죽어 있어도 리다이렉트는 나간다.
 *  - 목적지는 코드에 적힌 두 곳뿐이다. 요청에서 URL 을 받지 않는다.
 *  - 개인 식별자(IP 등)는 남기지 않는다. 그래서 숫자는 「사람 수」가 아니라 「연 횟수」다.
 */
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { createHash, timingSafeEqual } from 'crypto';

export const QR_EVENT = 'qr_scan';
const LOG_TIMEOUT_MS = 800;
const FALLBACK_URL = 'https://biteme.co.jp/';
const PAGE_SIZE = 1000;

const TARGETS = {
  ig: { url: 'https://www.instagram.com/biteme_jp/', label: '인스타그램' },
  line: { url: 'https://line.me/R/ti/p/@621txosw', label: 'LINE' },
} as const;
type Channel = keyof typeof TARGETS;

const BOT_UA = /bot|crawler|spider|preview|facebookexternalhit|slackbot|twitterbot|whatsapp|telegram|line-?poker/i;

export function parseCode(raw: unknown): { channel: Channel; place: string } | null {
  if (typeof raw !== 'string') return null;
  const m = /^(ig|line)(?:-([a-z0-9][a-z0-9-]{0,29}))?$/.exec(raw.trim().toLowerCase());
  return m ? { channel: m[1] as Channel, place: m[2] ?? '' } : null;
}

function supabaseHeaders(key: string): Record<string, string> {
  return { apikey: key, Authorization: `Bearer ${key}` };
}

async function logScan(req: VercelRequest, channel: Channel, place: string): Promise<void> {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return;

  const ua = String(req.headers['user-agent'] ?? '');
  const code = place ? `${channel}-${place}` : channel;
  try {
    const r = await fetch(`${url}/rest/v1/events`, {
      method: 'POST',
      headers: { ...supabaseHeaders(key), 'Content-Type': 'application/json', Prefer: 'return=minimal' },
      body: JSON.stringify({
        event_type: QR_EVENT,
        session_id: `qr:${code}`,
        properties: { code, channel, place, bot: !ua || BOT_UA.test(ua), ua: ua.slice(0, 200) },
        page_path: `/q/${code}`,
        referrer: null,
      }),
      signal: AbortSignal.timeout(LOG_TIMEOUT_MS),
    });
    if (!r.ok) console.error('[QR] 스캔 기록 실패(리다이렉트는 정상):', r.status);
  } catch (e) {
    console.error('[QR] 스캔 기록 실패(리다이렉트는 정상):', e instanceof Error ? e.message : e);
  }
}

function isAuthorized(header: string | undefined): boolean {
  const secret = process.env.ADMIN_SECRET;
  if (!secret || !header?.startsWith('Basic ')) return false;
  const decoded = Buffer.from(header.slice(6), 'base64').toString('utf8');
  const password = decoded.slice(decoded.indexOf(':') + 1);
  const hash = (v: string) => createHash('sha256').update(v).digest();
  return timingSafeEqual(hash(password), hash(secret));
}

interface ScanRow {
  created_at: string;
  properties: { code?: string; bot?: boolean } | null;
}

async function readScans(): Promise<ScanRow[]> {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error('Supabase 환경변수 없음');
  const rows: ScanRow[] = [];
  for (let offset = 0; ; offset += PAGE_SIZE) {
    const q = `event_type=eq.${QR_EVENT}&select=created_at,properties&order=created_at.asc,id.asc&limit=${PAGE_SIZE}&offset=${offset}`;
    const r = await fetch(`${url}/rest/v1/events?${q}`, { headers: supabaseHeaders(key) });
    if (!r.ok) throw new Error(`조회 실패 ${r.status}`);
    const page = (await r.json()) as ScanRow[];
    rows.push(...page);
    if (page.length < PAGE_SIZE) return rows;
  }
}

/** 일본 날짜(JST) */
const jstDate = (ms: number) => new Date(ms + 9 * 3600_000).toISOString().slice(0, 10);

export function renderStats(rows: ScanRow[], now = Date.now()): string {
  // 날짜 줄은 달력에서 만든다 — 0건인 날도 보여야 한다
  const days = Array.from({ length: 30 }, (_, i) => jstDate(now - i * 86400_000));
  const totals = new Map<string, number>([['ig', 0], ['line', 0]]);
  const daily = new Map<string, number>();
  for (const row of rows) {
    // 저장된 값도 형식을 다시 확인한다 — events 에는 브라우저가 보낸 값도 들어온다
    const parsed = parseCode(row.properties?.code);
    if (!parsed || row.properties?.bot) continue;
    const code = parsed.place ? `${parsed.channel}-${parsed.place}` : parsed.channel;
    totals.set(code, (totals.get(code) ?? 0) + 1);
    const k = `${jstDate(Date.parse(row.created_at))}|${code}`;
    daily.set(k, (daily.get(k) ?? 0) + 1);
  }
  const codes = [...totals.keys()].sort();
  const n = (v: number) => v.toLocaleString('ko-KR');
  const head = codes
    .map((c) => {
      const p = parseCode(c)!;
      return `<th>${TARGETS[p.channel].label}${p.place ? ` · ${p.place}` : ''}<small>/q/${c}</small></th>`;
    })
    .join('');
  const body = days
    .map((d) => `<tr><td>${d}</td>${codes.map((c) => `<td>${n(daily.get(`${d}|${c}`) ?? 0)}</td>`).join('')}</tr>`)
    .join('');
  return `<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta name="robots" content="noindex"><title>일본 QR 스캔 수</title>
<style>body{font:14px/1.6 system-ui,sans-serif;margin:32px auto;max-width:960px;padding:0 16px;color:#222}div{overflow-x:auto}table{border-collapse:collapse;width:100%;font-size:13px}th,td{border-bottom:1px solid #e5e5e5;padding:9px 12px;text-align:right;white-space:nowrap}th:first-child,td:first-child{text-align:left}small{display:block;color:#888;font-weight:400}.t td{font-weight:700;color:#E86518}</style>
<h1>일본 QR 스캔 수</h1><p>QR 을 연 횟수입니다(같은 사람이 여러 번 열면 여러 번 집계). 일본 시간 기준, 일별은 최근 30일.</p>
<div><table><thead><tr><th>날짜</th>${head}</tr></thead><tbody><tr class="t"><td>전체 누적</td>${codes.map((c) => `<td>${n(totals.get(c)!)}</td>`).join('')}</tr>${body}</tbody></table></div></html>`;
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  // 캐시가 끼면 스캔이 한 번만 잡힌다
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  res.setHeader('X-Robots-Tag', 'noindex');

  if (req.query.code === 'stats') {
    if (!isAuthorized(req.headers.authorization)) {
      res.setHeader('WWW-Authenticate', 'Basic realm="QR stats", charset="UTF-8"');
      return res.status(401).send('Unauthorized');
    }
    try {
      const html = renderStats(await readScans());
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      return res.status(200).send(html);
    } catch (e) {
      console.error('[QR] 통계 조회 실패:', e instanceof Error ? e.message : e);
      return res.status(500).send('스캔 수를 불러오지 못했습니다. 잠시 후 다시 열어 주세요.');
    }
  }

  const parsed = parseCode(req.query.code);
  if (!parsed) return res.redirect(302, FALLBACK_URL);
  // HEAD 는 링크 미리보기다. 기록하지 않는다.
  if (req.method !== 'HEAD') await logScan(req, parsed.channel, parsed.place);
  return res.redirect(302, TARGETS[parsed.channel].url);
}
