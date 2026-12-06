// 대한민국 표준시(Asia/Seoul, KST) 기준 날짜 유틸리티

export const KST_TIMEZONE = 'Asia/Seoul';

export interface DateParts {
  year: number;
  month: number;
  day: number;
}

/**
 * 주어진 Date(기본값: 현재 시각)의 대한민국(Asia/Seoul) 기준 연/월/일을 반환합니다.
 */
export function getKstDateParts(date: Date = new Date()): DateParts {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: KST_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  const parts = formatter.formatToParts(date);
  const year = Number(parts.find((p) => p.type === 'year')?.value);
  const month = Number(parts.find((p) => p.type === 'month')?.value);
  const day = Number(parts.find((p) => p.type === 'day')?.value);
  return { year, month, day };
}

/**
 * 대한민국(Asia/Seoul) 기준 오늘 날짜를 YYYY-MM-DD 문자열로 반환합니다.
 */
export function getKstTodayStr(date: Date = new Date()): string {
  const { year, month, day } = getKstDateParts(date);
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/**
 * YYYY-MM-DD(또는 YYYY.MM.DD) 형식의 날짜 문자열을 타임존 오차 없이 연/월/일로 파싱합니다.
 */
export function parseDateParts(dateStr?: string | null): DateParts | null {
  if (!dateStr) return null;
  const match = dateStr.trim().match(/^(\d{4})[-.](\d{1,2})[-.](\d{1,2})/);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (!year || month < 1 || month > 12 || day < 1 || day > 31) return null;
  return { year, month, day };
}
