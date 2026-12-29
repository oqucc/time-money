import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Identity } from "@icp-sdk/core/agent";
import { coreActor, unwrap } from "../lib/ic";
import type { AppData } from "../lib/hooks";
import { useToast } from "../lib/hooks";
import { useI18n } from "../lib/i18n";
import { COUNTRY_CATALOG, type CatalogCountry } from "../lib/countries";
import { dateOnly, parseScaled, percent, usd } from "../lib/format";
import type { FxRate } from "../bindings/time_core";

/**
 * Сетка продуктовых корзин: основатель вручную вносит стоимость корзины из отчёта,
 * курс к доллару канистра берёт сама из Exchange Rate Canister (XRC), сетка сразу
 * пересчитывает на человека и в доллары и показывает медиану.
 * Делитель «человек в корзине» зашит в каталог (Турция — семья из 4).
 * Черновики хранятся в браузере, пока не сохранены в ядро.
 */

/** `fx` — ручной курс, только если XRC не знает валюту. */
type Draft = { basket: string; url: string; fx?: string };
type Row = {
  c: CatalogCountry;
  draft: Draft;
  /** Корзина на человека в micro-USD по черновику (null — не заполнено/ошибка). */
  draftUsd: bigint | null;
  perPersonMilli: bigint | null;
  fxMicro: bigint | null;
  savedUsd: bigint | null;
  savedAt?: bigint;
  dirty: boolean;
  rate?: FxRate;
  /** XRC не дал курс — показываем поле для ручного ввода. */
  manualFx: boolean;
};

const DRAFT_KEY = "basket-drafts-v1";

function loadDrafts(): Record<string, Draft> {
  try {
    return JSON.parse(localStorage.getItem(DRAFT_KEY) || "{}");
  } catch {
    return {};
  }
}
function storeDrafts(d: Record<string, Draft>) {
  try {
    localStorage.setItem(DRAFT_KEY, JSON.stringify(d));
  } catch {
    /* хранилище недоступно — черновики живут до перезагрузки */
  }
}

function medianOf(values: bigint[]): bigint | null {
  if (values.length === 0) return null;
  const v = [...values].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const n = v.length;
  return n % 2 ? v[(n - 1) / 2] : (v[n / 2 - 1] + v[n / 2]) / 2n;
}

function meanOf(values: bigint[]): bigint | null {
  if (values.length === 0) return null;
  return values.reduce((a, b) => a + b, 0n) / BigInt(values.length);
}

/** Строка для поля ввода из хранимого значения × scale. */
const fromScaled = (v: bigint, digits: number) => (Number(v) / 10 ** digits).toString();

/** Курс старше суток — пора обновить. */
const FX_STALE_NS = 24n * 3_600n * 1_000_000_000n;
const nowNs = () => BigInt(Date.now()) * 1_000_000n;

function fxText(micro: bigint, lang: string): string {
  const v = Number(micro) / 1e6;
  const digits = v >= 1000 ? 0 : v >= 10 ? 2 : 4;
  return new Intl.NumberFormat(lang === "ru" ? "ru-RU" : "en-US", { maximumFractionDigits: digits }).format(v);
}

export function BasketGrid({
  identity,
  data,
  refresh,
}: {
  identity: Identity;
  data: AppData;
  refresh: () => Promise<void>;
}) {
  const { t, lang } = useI18n();
  const toast = useToast();
  const [drafts, setDrafts] = useState<Record<string, Draft>>(loadDrafts);
  const [busy, setBusy] = useState<string | null>(null);
  const [force, setForce] = useState<Record<string, boolean>>({});
  const [showDeveloped, setShowDeveloped] = useState(false);
  const [rates, setRates] = useState<Map<string, FxRate>>(new Map());
  const [fxErrors, setFxErrors] = useState<Record<string, string>>({});
  const autoTried = useRef(false);

  useEffect(() => storeDrafts(drafts), [drafts]);

  const loadRates = useCallback(async () => {
    const list = await coreActor(identity).get_fx_rates();
    setRates(new Map(list.map((r) => [r.currency, r])));
    return list;
  }, [identity]);

  const saved = useMemo(() => {
    const m = new Map<string, (typeof data.oracle.countries)[number]>();
    data.oracle.countries.forEach((c) => m.set(c.country.code, c));
    return m;
  }, [data.oracle.countries]);

  const rows: Row[] = useMemo(
    () =>
      COUNTRY_CATALOG.map((c) => {
        const s = saved.get(c.code);
        const people = BigInt(c.people);
        // В поле показываем значение «как в отчёте» (для Турции — на семью).
        const fallback: Draft = s
          ? { basket: fromScaled(s.country.basket_local_milli * people, 3), url: s.country.source_url }
          : { basket: "", url: "" };
        const draft = drafts[c.code] ?? fallback;
        const basketMilli = parseScaled(draft.basket, 3);
        const rate = rates.get(c.currency);
        const manualFx = !rate && fxErrors[c.currency] !== undefined;
        const fxMicro = rate
          ? rate.local_per_usd_micro
          : manualFx
            ? parseScaled(draft.fx ?? "", 6)
            : s
              ? s.country.local_per_usd_micro
              : null;
        const perPersonMilli = basketMilli ? basketMilli / people : null;
        const draftUsd =
          perPersonMilli && fxMicro && fxMicro > 0n ? (perPersonMilli * 1_000_000_000n) / fxMicro : null;
        const savedUsd = s ? s.basket_usd_micro : null;
        const dirty =
          drafts[c.code] !== undefined &&
          draftUsd !== null &&
          (!s ||
            perPersonMilli !== s.country.basket_local_milli ||
            (manualFx && fxMicro !== s.country.local_per_usd_micro) ||
            draft.url.trim() !== s.country.source_url);
        return {
          c, draft, draftUsd, perPersonMilli, fxMicro, savedUsd, savedAt: s?.country.updated_at, dirty, rate, manualFx,
        };
      }),
    [drafts, saved, rates, fxErrors],
  );

  // Медиана: черновик, если он заполнен, иначе сохранённое значение.
  const effective = rows
    .map((r) => ({ code: r.c.code, v: r.draftUsd ?? r.savedUsd }))
    .filter((x): x is { code: string; v: bigint } => x.v !== null);
  const values = effective.map((x) => x.v);
  const median = medianOf(values);
  const mean = meanOf(values);
  const sorted = [...effective].sort((a, b) => (a.v < b.v ? -1 : a.v > b.v ? 1 : 0));
  const medianCodes = new Set<string>(
    sorted.length === 0
      ? []
      : sorted.length % 2
        ? [sorted[(sorted.length - 1) / 2].code]
        : [sorted[sorted.length / 2 - 1].code, sorted[sorted.length / 2].code],
  );
  const dirtyRows = rows.filter((r) => r.dirty);

  const setField = (code: string, field: "basket" | "url" | "fx", value: string, base: Draft) =>
    setDrafts((d) => ({ ...d, [code]: { ...(d[code] ?? base), [field]: value } }));

  const clearDraft = (code: string) =>
    setDrafts((d) => {
      const n = { ...d };
      delete n[code];
      return n;
    });

  const saveRow = async (r: Row): Promise<boolean> => {
    if (!r.perPersonMilli || !r.fxMicro) return false;
    const res = await coreActor(identity).oracle_upsert_country(
      {
        code: r.c.code,
        name: lang === "ru" ? r.c.ru : r.c.en,
        currency: r.c.currency,
        basket_local_milli: r.perPersonMilli,
        // Канистра подставит свой курс из XRC; ручной учитывается, только если его нет.
        local_per_usd_micro: r.fxMicro,
        period: "",
        source_url: r.draft.url.trim(),
        source_sha256: "",
      },
      force[r.c.code] ?? false,
    );
    unwrap(res);
    clearDraft(r.c.code);
    return true;
  };

  const run = async (key: string, fn: () => Promise<string>) => {
    setBusy(key);
    try {
      toast("ok", await fn());
      await refresh();
    } catch (e) {
      toast("error", t("errGeneric", { message: e instanceof Error ? e.message : String(e) }));
      await refresh();
    } finally {
      setBusy(null);
    }
  };

  const visibleRows = rows.filter((r) => showDeveloped || r.c.group === "emerging" || r.draftUsd || r.savedUsd);
  const currencies = [...new Set(visibleRows.map((r) => r.c.currency))];

  const refreshFx = async (silent: boolean) => {
    setBusy("fx");
    try {
      const results = unwrap(await coreActor(identity).admin_refresh_fx(currencies));
      const errors: Record<string, string> = {};
      results.forEach((r) => {
        if (r.error !== undefined) errors[r.currency] = r.error;
      });
      setFxErrors(errors);
      await loadRates();
      await refresh();
      const ok = results.length - Object.keys(errors).length;
      const failed = Object.entries(errors).map(([c, e]) => `${c}: ${e}`);
      // Дата самых свежих форекс-данных: объясняет, почему числа могли не измениться.
      const newest = results.reduce<bigint>((m, r) => {
        const ts = r.rate?.forex_timestamp;
        return ts !== undefined && ts > m ? ts : m;
      }, 0n);
      const dateNote =
        newest > 0n
          ? t("gridFxDate", {
              date: new Date(Number(newest) * 1000).toLocaleDateString(lang === "ru" ? "ru-RU" : "en-US", { day: "numeric", month: "long", timeZone: "UTC" }),
            })
          : null;
      if (!silent || failed.length) {
        toast(failed.length ? "error" : "ok", [t("gridFxDone", { ok, total: results.length }), dateNote, ...failed].filter(Boolean).join(". "));
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (!silent) toast("error", msg.includes("меньше минуты") ? t("gridFxCooldown") : t("errGeneric", { message: msg }));
    } finally {
      setBusy(null);
    }
  };

  // Курсы подтягиваются сами: при открытии сетки, если каких-то нет или они старше суток.
  useEffect(() => {
    if (autoTried.current) return;
    autoTried.current = true;
    loadRates()
      .then((list) => {
        const have = new Map(list.map((r) => [r.currency, r]));
        const stale = currencies.some((c) => {
          const r = have.get(c);
          return !r || nowNs() - r.fetched_at > FX_STALE_NS;
        });
        if (stale) void refreshFx(true);
      })
      .catch(() => {
        /* нет связи — курсы обновятся по кнопке */
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const saveAll = () =>
    run("all", async () => {
      let ok = 0;
      const failed: string[] = [];
      for (const r of dirtyRows) {
        try {
          if (await saveRow(r)) ok++;
        } catch (e) {
          failed.push(`${r.c.code}: ${e instanceof Error ? e.message : String(e)}`);
        }
      }
      if (failed.length) throw new Error(`${t("gridSavedCount", { count: ok })}. ${failed.join("; ")}`);
      return t("gridSavedCount", { count: ok });
    });

  const visible = visibleRows;
  const name = (c: CatalogCountry) => (lang === "ru" ? c.ru : c.en);

  return (
    <section className="admin-block basket-grid" aria-labelledby="adm-basket">
      <h2 id="adm-basket" className="section-title">
        {t("gridTitle")}
      </h2>
      <p className="lead-sm">{t("gridLead")}</p>

      <div className="grid-summary" aria-live="polite">
        <div className="grid-median">
          <span className="reg-label">{t("gridMedian", { count: values.length })}</span>
          <span className="reg-big">{median !== null ? usd(median, lang) : "—"}</span>
          <span className="muted">
            {median !== null ? t("gridPerHour", { price: usd(median / 730n, lang, 3) }) : t("gridNeedData")}
          </span>
        </div>
        <div>
          <span className="reg-label">{t("gridMean")}</span>
          <span className="reg-mid">{mean !== null ? usd(mean, lang) : "—"}</span>
        </div>
        <div>
          <span className="reg-label">{t("gridInSystem")}</span>
          <span className="reg-mid">
            {data.oracle.median_now_usd_micro !== undefined ? usd(data.oracle.median_now_usd_micro, lang) : "—"}
          </span>
        </div>
        <div className="grid-actions">
          <button className="btn btn-secondary" disabled={busy !== null} onClick={() => refreshFx(false)}>
            {busy === "fx" ? t("gridFxRefreshing") : t("gridFxRefresh")}
          </button>
          <button className="btn btn-primary" disabled={busy !== null || dirtyRows.length === 0} onClick={saveAll}>
            {busy === "all" ? t("gridSaving") : t("gridSaveAll", { count: dirtyRows.length })}
          </button>
        </div>
      </div>

      <div className="table-wrap grid-wrap">
        <table className="table grid-table">
          <thead>
            <tr>
              <th scope="col">{t("colCountry")}</th>
              <th scope="col">{t("gridColWhere")}</th>
              <th scope="col">{t("gridColBasket")}</th>
              <th scope="col" className="num">
                {t("gridColFx")}
              </th>
              <th scope="col">{t("gridColLink")}</th>
              <th scope="col" className="num">
                {t("gridColUsd")}
              </th>
              <th scope="col">{t("gridColStatus")}</th>
            </tr>
          </thead>
          <tbody>
            {visible.map((r) => {
              const base = r.draft;
              const invalid = (s: string, ok: boolean) => s.trim() !== "" && !ok;
              const isMedian = medianCodes.has(r.c.code);
              return (
                <tr key={r.c.code} className={`${isMedian ? "is-median" : ""}${r.dirty ? " is-dirty" : ""}`}>
                  <th scope="row" className="grid-country">
                    <span className="grid-name">{name(r.c)}</span>
                    <span className="muted">
                      {r.c.code} {r.c.currency}
                    </span>
                    {r.c.group === "developed" && <span className="badge">{t("gridDeveloped")}</span>}
                  </th>
                  <td className="grid-hint">
                    <a href={r.c.sourceUrl} target="_blank" rel="noopener noreferrer">
                      {r.c.sourceName}
                    </a>
                    <span>{lang === "ru" ? r.c.hintRu : r.c.hintEn}</span>
                  </td>
                  <td>
                    <input
                      className="cell"
                      inputMode="decimal"
                      value={base.basket}
                      placeholder="0"
                      aria-label={`${name(r.c)}: ${t("gridColBasket")}`}
                      aria-invalid={invalid(base.basket, parseScaled(base.basket, 3) !== null)}
                      onChange={(e) => setField(r.c.code, "basket", e.target.value, base)}
                    />
                    {r.c.people > 1 && <span className="muted cell-note">{t("gridPerFamily", { count: r.c.people })}</span>}
                  </td>
                  <td className="num grid-fx">
                    {r.rate ? (
                      <>
                        <span className="grid-fx-value">{fxText(r.rate.local_per_usd_micro, lang)}</span>
                        <span className="muted">
                          {t("gridFxSource", {
                            date: dateOnly(
                              r.rate.forex_timestamp !== undefined
                                ? r.rate.forex_timestamp * 1_000_000_000n
                                : r.rate.fetched_at,
                              lang,
                            ),
                            count: Number(r.rate.sources),
                          })}
                        </span>
                      </>
                    ) : r.manualFx ? (
                      <>
                        <input
                          className="cell"
                          inputMode="decimal"
                          value={base.fx ?? ""}
                          placeholder="0"
                          aria-label={`${name(r.c)}: ${t("gridColFx")}`}
                          aria-invalid={invalid(base.fx ?? "", parseScaled(base.fx ?? "", 6) !== null)}
                          onChange={(e) => setField(r.c.code, "fx", e.target.value, base)}
                        />
                        <span className="muted">{t("gridFxManual")}</span>
                      </>
                    ) : (
                      <span className="muted">{busy === "fx" ? t("gridFxRefreshing") : t("gridFxNone")}</span>
                    )}
                  </td>
                  <td>
                    <input
                      className="cell cell-url"
                      type="url"
                      value={base.url}
                      placeholder="https://…"
                      maxLength={512}
                      aria-label={`${name(r.c)}: ${t("gridColLink")}`}
                      aria-invalid={invalid(base.url, base.url.trim().startsWith("https://"))}
                      onChange={(e) => setField(r.c.code, "url", e.target.value, base)}
                    />
                  </td>
                  <td className="num grid-usd">
                    {r.draftUsd !== null ? usd(r.draftUsd, lang) : r.savedUsd !== null ? usd(r.savedUsd, lang) : "—"}
                    {isMedian && <span className="grid-median-mark">{t("gridMedianMark")}</span>}
                  </td>
                  <td className="grid-status">
                    {r.dirty ? (
                      <>
                        <button
                          className="btn btn-secondary btn-sm"
                          disabled={busy !== null}
                          onClick={() =>
                            run(r.c.code, async () => {
                              await saveRow(r);
                              return t("adminCountrySaved");
                            })
                          }
                        >
                          {busy === r.c.code ? t("gridSaving") : t("gridSave")}
                        </button>
                        {r.savedUsd !== null && (
                          // Проверка скачка имеет смысл, только если есть прошлое значение.
                          <label className="check check-sm">
                            <input
                              type="checkbox"
                              checked={force[r.c.code] ?? false}
                              onChange={(e) => setForce({ ...force, [r.c.code]: e.target.checked })}
                            />
                            <span>{t("gridForce", { pct: percent(data.stats.params.max_basket_jump_ppm, lang) })}</span>
                          </label>
                        )}
                        {drafts[r.c.code] && (
                          <button className="btn btn-quiet btn-sm" onClick={() => clearDraft(r.c.code)}>
                            {t("gridReset")}
                          </button>
                        )}
                      </>
                    ) : r.savedUsd !== null ? (
                      <>
                        <span className="badge badge-ok">{t("gridSaved")}</span>
                        {r.savedAt !== undefined && <span className="muted">{dateOnly(r.savedAt, lang)}</span>}
                        <button
                          className="btn btn-quiet btn-sm"
                          disabled={busy !== null}
                          onClick={() =>
                            run(`rm-${r.c.code}`, async () => {
                              unwrap(await coreActor(identity).oracle_remove_country(r.c.code));
                              clearDraft(r.c.code);
                              return t("adminRemoved");
                            })
                          }
                        >
                          {t("adminRemove")}
                        </button>
                      </>
                    ) : (
                      <span className="muted">{t("gridEmpty")}</span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <label className="check grid-toggle">
        <input type="checkbox" checked={showDeveloped} onChange={(e) => setShowDeveloped(e.target.checked)} />
        <span>{t("gridShowDeveloped")}</span>
      </label>
    </section>
  );
}
