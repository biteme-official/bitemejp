import { useEffect, useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";

/**
 * 메인 페이지 연말연시 발송 일정 팝업 (달력형)
 *
 * 국내몰 연휴 배송안내 이미지와 같은 구성(주 단위 달력 + 날짜별 한 줄 + 하단 ※ 안내)을
 * 이미지 대신 코드로 그린다. 일본어 문구는 사업부 제공 원문 기준.
 *
 * - 닫기 / 今日は表示しない(일본 시간 기준 그날 하루 숨김)
 * - HIDE_AFTER 가 지나면 자동으로 뜨지 않는다 → 내리는 작업 불필요
 * - 사이트 맨 위 띠 배너(NoticeBanner)와 같은 날 사라진다
 */

/** JST 2027-01-05 00:00. ⚠️ 반드시 UTC(Z) 로 적을 것 */
const HIDE_AFTER = "2027-01-04T15:00:00Z";
const STORAGE_KEY = "holiday_popup_2026_hide_date";

type Day = {
  date: string;
  /** 0=日 … 6=土 */
  dow: number;
  /** 강조(발송 휴지) 칸 */
  off?: boolean;
  lines?: string[];
  /** 주황(안내) / 빨강(휴지) / 초록(재개) */
  tone?: "info" | "off" | "resume";
};

const WEEKS: Day[][] = [
  [
    { date: "12/20", dow: 0 },
    { date: "12/21", dow: 1 },
    { date: "12/22", dow: 2 },
    { date: "12/23", dow: 3, lines: ["以降の", "ご注文は", "1/4発送"], tone: "info" },
    { date: "12/24", dow: 4, off: true, lines: ["発送休止"], tone: "off" },
    { date: "12/25", dow: 5, off: true, lines: ["発送休止"], tone: "off" },
    { date: "12/26", dow: 6, off: true, lines: ["発送休止"], tone: "off" },
  ],
  [
    { date: "12/27", dow: 0, off: true, lines: ["発送休止"], tone: "off" },
    { date: "12/28", dow: 1, off: true, lines: ["発送休止"], tone: "off" },
    { date: "12/29", dow: 2, off: true, lines: ["発送休止"], tone: "off" },
    { date: "12/30", dow: 3, off: true, lines: ["発送休止"], tone: "off" },
    { date: "12/31", dow: 4, off: true, lines: ["発送休止"], tone: "off" },
    { date: "1/1", dow: 5, off: true, lines: ["元日", "発送休止"], tone: "off" },
    { date: "1/2", dow: 6, off: true, lines: ["発送休止"], tone: "off" },
  ],
  [
    { date: "1/3", dow: 0, off: true, lines: ["発送休止"], tone: "off" },
    { date: "1/4", dow: 1, lines: ["発送再開"], tone: "resume" },
    { date: "1/5", dow: 2 },
    { date: "1/6", dow: 3 },
    { date: "1/7", dow: 4 },
    { date: "1/8", dow: 5 },
    { date: "1/9", dow: 6 },
  ],
];

const DOW_LABELS = ["日", "月", "火", "水", "木", "金", "土"];

const NOTES = [
  "12月23日（水）以降にいただいたご注文は、1月4日（月）以降、ご注文順に順次発送いたします。",
  "休業期間中もご注文は承っております。",
  "お問い合わせへのご返信は1月4日（月）以降となります。",
  "年末年始は配送の混雑により、通常よりも商品のお届けにお時間をいただく場合がございます。",
];

/** 일본 시간 기준 오늘 날짜 (YYYY-MM-DD) */
function todayJst(): string {
  return new Date(Date.now() + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

function dowColor(dow: number) {
  if (dow === 0) return "text-red-500";
  if (dow === 6) return "text-blue-500";
  return "text-foreground";
}

const TONE_CLASS: Record<NonNullable<Day["tone"]>, string> = {
  info: "text-primary",
  off: "text-red-600",
  resume: "text-emerald-600",
};

export function HolidayShippingPopup() {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (Date.now() > new Date(HIDE_AFTER).getTime()) return;
    try {
      if (localStorage.getItem(STORAGE_KEY) === todayJst()) return;
    } catch {
      // localStorage 를 못 쓰는 환경이면 그냥 띄운다
    }
    setOpen(true);
  }, []);

  const hideToday = () => {
    try {
      localStorage.setItem(STORAGE_KEY, todayJst());
    } catch {
      // 저장 실패해도 닫기는 한다
    }
    setOpen(false);
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent onOpenAutoFocus={(e) => e.preventDefault()} className="w-[calc(100%-1.5rem)] max-w-md p-0 gap-0 overflow-hidden border-0 bg-primary rounded-lg max-h-[90vh] overflow-y-auto [&>button]:text-white [&>button]:opacity-90">
        <div className="px-4 pt-5 pb-3 text-center text-white">
          <DialogTitle className="text-xl sm:text-2xl font-bold tracking-wide">
            年末年始 発送のご案内
          </DialogTitle>
          <DialogDescription className="mt-1 text-xs sm:text-sm text-white/90">
            倉庫移転作業および年末年始休業のため、
            <br />
            下記期間は商品の発送をお休みさせていただきます。
          </DialogDescription>
        </div>

        <div className="mx-3 mb-3 rounded-md bg-white text-foreground">
          {/* 달력 */}
          <div className="px-1.5 pt-3 pb-2">
            <div className="grid grid-cols-7 text-center text-xs font-bold mb-1">
              {DOW_LABELS.map((label, i) => (
                <div key={label} className={cn(dowColor(i), i > 0 && i < 6 && "text-muted-foreground")}>
                  {label}
                </div>
              ))}
            </div>
            {WEEKS.map((week) => (
              <div key={week[0].date} className="grid grid-cols-7 gap-0.5 text-center">
                {week.map((day) => (
                  <div
                    key={day.date}
                    className={cn("min-h-[64px] rounded py-1.5 px-0.5", day.off && "bg-red-50")}
                  >
                    <div
                      className={cn(
                        "inline-block text-xs sm:text-sm font-bold leading-tight",
                        day.off
                          ? "rounded-full bg-red-600 text-white px-1 sm:px-1.5 py-0.5"
                          : day.tone === "resume"
                            ? "rounded-full bg-emerald-600 text-white px-1 sm:px-1.5 py-0.5"
                            : dowColor(day.dow),
                      )}
                    >
                      {day.date}
                    </div>
                    {day.lines && (
                      <div
                        className={cn(
                          "mt-1 text-[10px] sm:text-[11px] font-bold leading-snug",
                          day.tone && TONE_CLASS[day.tone],
                        )}
                      >
                        {day.lines.map((line) => (
                          <div key={line}>{line}</div>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            ))}
          </div>

          {/* 기간 요약 */}
          <div className="mx-3 mb-3 rounded bg-accent px-3 py-2 text-xs sm:text-sm leading-relaxed">
            <div>
              <span className="font-bold">■発送休止期間</span>　2026年12月24日（木）～2027年1月3日（日）
            </div>
            <div>
              <span className="font-bold">■発送再開</span>　2027年1月4日（月）より順次発送
            </div>
          </div>

          {/* ※ 안내 */}
          <ul className="border-t border-primary/20 px-3 py-3 space-y-1.5 text-[11px] sm:text-xs text-muted-foreground leading-relaxed">
            {NOTES.map((note) => (
              <li key={note} className="flex gap-1">
                <span>※</span>
                <span>{note}</span>
              </li>
            ))}
          </ul>
        </div>

        <div className="flex text-sm text-white border-t border-white/30">
          <button type="button" onClick={hideToday} className="flex-1 py-3 hover:bg-white/10">
            今日は表示しない
          </button>
          <button
            type="button"
            onClick={() => setOpen(false)}
            className="flex-1 py-3 font-bold border-l border-white/30 hover:bg-white/10"
          >
            閉じる
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
