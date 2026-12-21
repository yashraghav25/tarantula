const pad = (n: number, width = 2): string => String(Math.trunc(n)).padStart(width, "0");

/** Local calendar date, YYYY-MM-DD. One "night" is one local date. */
export function localDate(at: Date): string {
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
}

/** ISO 8601 local time with milliseconds and the UTC offset, e.g. 2026-12-21T02:00:00.000+05:30. */
export function isoWithOffset(at: Date): string {
  const offsetMinutes = -at.getTimezoneOffset();
  const sign = offsetMinutes >= 0 ? "+" : "-";
  const abs = Math.abs(offsetMinutes);
  const time = `${pad(at.getHours())}:${pad(at.getMinutes())}:${pad(at.getSeconds())}.${pad(at.getMilliseconds(), 3)}`;
  return `${localDate(at)}T${time}${sign}${pad(abs / 60)}:${pad(abs % 60)}`;
}
