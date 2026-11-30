import { useEffect, useMemo, useState } from "react";
import type { Identity } from "@icp-sdk/core/agent";
import { coreActor, unwrap } from "../lib/ic";
import type { AppData } from "../lib/hooks";
import { useToast } from "../lib/hooks";
import { useI18n } from "../lib/i18n";
import { COUNTRY_CATALOG, type CatalogCountry } from "../lib/countries";
import { dateOnly, parseScaled, usd } from "../lib/format";

/**
 * Сетка продуктовых корзин: основатель вручную вносит найденные значения,
 * сетка сразу пересчитывает на человека и в доллары и показывает медиану.
 * Черновики хранятся в браузере, пока не сохранены в ядро.
 */

type Draft = { basket: string; people: string; fx: string; period: string; url: string };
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
const fromScaled = (v: bigint, digits: number) => {
  const s = (Number(v) / 10 ** digits).toString();
  return s;
};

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

  useEffect(() => storeDrafts(drafts), [drafts]);

  const saved = useMemo(() => {
    const m = new Map<string, (typeof data.oracle.countries)[number]>();
    data.oracle.countries.forEach((c) => m.set(c.country.code, c));
    return m;
  }, [data.oracle.countries]);

  const rows: Row[] = useMemo(
    () =>
      COUNTRY_CATALOG.map((c) => {
        const s = saved.get(c.code);
        const fallback: Draft = s
          ? {
              basket: fromScaled(s.country.basket_local_milli, 3),
              people: "1",
              fx: fromScaled(s.country.local_per_usd_micro, 6),
              period: s.country.period,
              url: s.country.source_url,
            }
          : { basket: "", people: String(c.people), fx: "", period: "", url: "" };
        const draft = drafts[c.code] ?? fallback;
        const basketMilli = parseScaled(draft.basket, 3);
        const people = /^\d{1,2}$/.test(draft.people.trim()) ? BigInt(draft.people.trim()) : null;
        const fxMicro = parseScaled(draft.fx, 6);
        const perPersonMilli = basketMilli && people && people > 0n ? basketMilli / people : null;
        const draftUsd =
          perPersonMilli && fxMicro && fxMicro > 0n ? (perPersonMilli * 1_000_000_000n) / fxMicro : null;
        const savedUsd = s ? s.basket_usd_micro : null;
        const dirty =
          drafts[c.code] !== undefined &&
          draftUsd !== null &&
          (!s ||
            perPersonMilli !== s.country.basket_local_milli ||
            fxMicro !== s.country.local_per_usd_micro ||
            draft.period !== s.country.period ||
            draft.url.trim() !== s.country.source_url);
        return { c, draft, draftUsd, perPersonMilli, fxMicro, savedUsd, savedAt: s?.country.updated_at, dirty };
      }),
    [drafts, saved],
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

  const setField = (code: string, field: keyof Draft, value: string, base: Draft) =>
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
        local_per_usd_micro: r.fxMicro,
        period: r.draft.period.trim(),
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

  const visible = rows.filter((r) => showDeveloped || r.c.group === "emerging" || r.draftUsd || r.savedUsd);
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
              <th scope="col">{t("gridColPeople")}</th>
              <th scope="col">{t("gridColFx")}</th>
              <th scope="col">{t("colPeriod")}</th>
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
                  </td>
                  <td>
                    <input
                      className="cell cell-xs"
                      inputMode="numeric"
                      value={base.people}
                      aria-label={`${name(r.c)}: ${t("gridColPeople")}`}
                      aria-invalid={invalid(base.people, /^[1-9]\d?$/.test(base.people.trim()))}
                      onChange={(e) => setField(r.c.code, "people", e.target.value, base)}
                    />
                  </td>
                  <td>
                    <input
                      className="cell"
                      inputMode="decimal"
                      value={base.fx}
                      placeholder="0"
                      aria-label={`${name(r.c)}: ${t("gridColFx")}`}
                      aria-invalid={invalid(base.fx, parseScaled(base.fx, 6) !== null)}
                      onChange={(e) => setField(r.c.code, "fx", e.target.value, base)}
                    />
                  </td>
                  <td>
                    <input
                      className="cell cell-sm"
                      value={base.period}
                      placeholder="2026-10"
                      maxLength={16}
                      aria-label={`${name(r.c)}: ${t("colPeriod")}`}
                      onChange={(e) => setField(r.c.code, "period", e.target.value, base)}
                    />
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
                        <label className="check check-sm">
                          <input
                            type="checkbox"
                            checked={force[r.c.code] ?? false}
                            onChange={(e) => setForce({ ...force, [r.c.code]: e.target.checked })}
                          />
                          <span>{t("gridForce")}</span>
                        </label>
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
