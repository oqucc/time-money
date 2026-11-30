export const E8S = 100_000_000n;
export const NS_PER_MS = 1_000_000n;
export const MS_PER_HOUR = 3_600_000;

export type Lang = "ru" | "en";
const locale = (lang: Lang) => (lang === "ru" ? "ru-RU" : "en-US");

/** e8s → строка TIME с нужным числом знаков (округление вниз). */
export function formatTime(e8s: bigint, lang: Lang, digits = 2): { int: string; frac: string } {
  const neg = e8s < 0n;
  const v = neg ? -e8s : e8s;
  const int = v / E8S;
  const frac = (v % E8S).toString().padStart(8, "0").slice(0, digits);
  const intStr = new Intl.NumberFormat(locale(lang)).format(int);
  return { int: (neg ? "−" : "") + intStr, frac };
}

export function timeString(e8s: bigint, lang: Lang, digits = 2): string {
  const { int, frac } = formatTime(e8s, lang, digits);
  const sep = lang === "ru" ? "," : ".";
  return digits > 0 ? `${int}${sep}${frac}` : int;
}

/** micro-USD → «$0,41». */
export function usd(micro: bigint | number, lang: Lang, digits = 2): string {
  const v = Number(micro) / 1_000_000;
  return new Intl.NumberFormat(locale(lang), {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(v);
}

/** Число × 1000 (местная валюта) → строка. */
export function milli(v: bigint, lang: Lang, currency?: string): string {
  const n = Number(v) / 1000;
  if (currency) {
    try {
      return new Intl.NumberFormat(locale(lang), { style: "currency", currency, maximumFractionDigits: 2 }).format(n);
    } catch {
      /* неизвестная валюта — без символа */
    }
  }
  return new Intl.NumberFormat(locale(lang), { maximumFractionDigits: 2 }).format(n);
}

export function percent(ppm: bigint | number, lang: Lang, digits = 0): string {
  return new Intl.NumberFormat(locale(lang), {
    style: "percent",
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(Number(ppm) / 1_000_000);
}

export function nsToDate(ns: bigint): Date {
  return new Date(Number(ns / NS_PER_MS));
}

export function dateTime(ns: bigint, lang: Lang): string {
  return new Intl.DateTimeFormat(locale(lang), { dateStyle: "medium", timeStyle: "short" }).format(nsToDate(ns));
}

export function dateOnly(ns: bigint, lang: Lang): string {
  return new Intl.DateTimeFormat(locale(lang), { dateStyle: "medium" }).format(nsToDate(ns));
}

export function dayToDate(day: bigint, lang: Lang): string {
  return new Intl.DateTimeFormat(locale(lang), { day: "numeric", month: "short" }).format(
    new Date(Number(day) * 86_400_000),
  );
}

/** Оставшееся время: «23 дн 4 ч» / «4 ч 12 мин». */
export function duration(ms: number, lang: Lang): string {
  const m = Math.max(0, Math.floor(ms / 60_000));
  const d = Math.floor(m / 1440);
  const h = Math.floor((m % 1440) / 60);
  const min = m % 60;
  const u = lang === "ru" ? { d: "дн", h: "ч", m: "мин" } : { d: "d", h: "h", m: "min" };
  if (d > 0) return `${d} ${u.d} ${h} ${u.h}`;
  if (h > 0) return `${h} ${u.h} ${min} ${u.m}`;
  return `${min} ${u.m}`;
}

export function shortPrincipal(p: string): string {
  return p.length > 16 ? `${p.slice(0, 5)}…${p.slice(-3)}` : p;
}

/** Строка «123,45» → целое × scale (без потерь float). */
export function parseScaled(input: string, scaleDigits: number): bigint | null {
  const s = input.trim().replace(/\s/g, "").replace(",", ".");
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  const [i, f = ""] = s.split(".");
  if (f.length > scaleDigits) return null;
  return BigInt(i) * 10n ** BigInt(scaleDigits) + BigInt(f.padEnd(scaleDigits, "0") || "0");
}

/** Сумма TIME без лишних нулей: 0,01 · 0,0001 · 2 · 1 234,5. */
export function tokens(e8s: bigint, lang: Lang): string {
  return new Intl.NumberFormat(locale(lang), { maximumFractionDigits: 8 }).format(Number(e8s) / 1e8);
}
