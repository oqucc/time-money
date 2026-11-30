import { useCallback, useEffect, useState, type FormEvent } from "react";
import type { Identity } from "@icp-sdk/core/agent";
import { Principal } from "@icp-sdk/core/principal";
import { coreActor, unwrap } from "../lib/ic";
import type { AppData } from "../lib/hooks";
import { useToast } from "../lib/hooks";
import { useI18n } from "../lib/i18n";
import type { Params as ParamsT, UserRow } from "../bindings/time_core";
import { BasketGrid } from "../components/BasketGrid";
import { dateTime, parseScaled, percent, shortPrincipal, timeString, usd } from "../lib/format";

type Props = { identity: Identity; data: AppData; refresh: () => Promise<void> };

export function Admin({ identity, data, refresh }: Props) {
  const { t } = useI18n();
  if (!data.role.is_admin) {
    return (
      <main className="admin">
        <h1 className="page-title">{t("adminTitle")}</h1>
        <p className="lead">{t("adminOnly")}</p>
      </main>
    );
  }
  return (
    <main className="admin">
      <h1 className="page-title">{t("adminTitle")}</h1>
      <Users identity={identity} refresh={refresh} />
      <Market identity={identity} data={data} refresh={refresh} />
      <BasketGrid identity={identity} data={data} refresh={refresh} />
      <Admins identity={identity} data={data} />
      <Params identity={identity} data={data} refresh={refresh} />
    </main>
  );
}

/** Выполнить действие с уведомлением об успехе/ошибке. */
function useAction() {
  const toast = useToast();
  const { t } = useI18n();
  const [busy, setBusy] = useState<string | null>(null);
  const run = useCallback(
    async (key: string, fn: () => Promise<string | void>) => {
      setBusy(key);
      try {
        const msg = await fn();
        if (msg) toast("ok", msg);
        return true;
      } catch (e) {
        toast("error", t("errGeneric", { message: e instanceof Error ? e.message : String(e) }));
        return false;
      } finally {
        setBusy(null);
      }
    },
    [toast, t],
  );
  return { busy, run };
}

const PAGE = 50n;

function Users({ identity, refresh }: { identity: Identity; refresh: () => Promise<void> }) {
  const { t, lang } = useI18n();
  const { busy, run } = useAction();
  const [rows, setRows] = useState<UserRow[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [verifying, setVerifying] = useState<string | null>(null);
  const [nullifier, setNullifier] = useState("");

  const load = useCallback(
    async (offset: bigint, append: boolean) => {
      const page = await coreActor(identity).admin_list_users(offset, PAGE);
      setRows((r) => (append ? [...r, ...page] : page));
      setHasMore(BigInt(page.length) === PAGE);
    },
    [identity],
  );

  useEffect(() => {
    void load(0n, false);
  }, [load]);

  const reload = async () => {
    await Promise.all([load(0n, false), refresh()]);
  };

  const verify = (e: FormEvent, p: string) => {
    e.preventDefault();
    void run(`v-${p}`, async () => {
      unwrap(await coreActor(identity).admin_verify(Principal.fromText(p), nullifier.trim()));
      setVerifying(null);
      await reload();
      return t("adminVerified");
    });
  };

  return (
    <section className="admin-block" aria-labelledby="adm-users">
      <h2 id="adm-users" className="section-title">
        {t("adminUsers")}
      </h2>
      {rows.length === 0 ? (
        <p className="empty">{t("adminNoUsers")}</p>
      ) : (
        <ul className="user-list">
          {rows.map((u) => {
            const p = u.principal.toText();
            return (
              <li key={p} className="user-row">
                <div className="user-main">
                  <code title={p}>{shortPrincipal(p)}</code>
                  <span className="muted">
                    {t("adminRegistered")} {dateTime(u.registered_at, lang)}
                  </span>
                </div>
                <div className="user-side">
                  <span className={u.verified_at !== undefined ? "badge badge-ok" : "badge"}>
                    {u.verified_at !== undefined ? t("adminVerified") : t("adminNotVerified")}
                  </span>
                  <span className="muted">{timeString(u.claimed_e8s, lang, 4)} TIME</span>
                  {u.verified_at !== undefined ? (
                    <button
                      className="btn btn-quiet"
                      disabled={busy !== null}
                      onClick={() =>
                        run(`r-${p}`, async () => {
                          unwrap(await coreActor(identity).admin_revoke_verification(u.principal));
                          await reload();
                          return t("adminRevoke");
                        })
                      }
                    >
                      {t("adminRevoke")}
                    </button>
                  ) : (
                    <button
                      className="btn btn-secondary"
                      onClick={() => {
                        setVerifying(verifying === p ? null : p);
                        setNullifier(`demo-${p.slice(0, 11)}`);
                      }}
                      aria-expanded={verifying === p}
                    >
                      {t("adminVerify")}
                    </button>
                  )}
                </div>
                {verifying === p && (
                  <form className="inline-form" onSubmit={(e) => verify(e, p)}>
                    <label className="field">
                      <span>{t("adminNullifier")}</span>
                      <input value={nullifier} onChange={(e) => setNullifier(e.target.value)} required maxLength={128} autoFocus />
                      <small>{t("adminNullifierHint")}</small>
                    </label>
                    <button className="btn btn-primary" disabled={busy !== null || !nullifier.trim()}>
                      {t("adminVerify")}
                    </button>
                  </form>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {hasMore && (
        <button className="btn btn-quiet" onClick={() => load(BigInt(rows.length), true)}>
          {t("adminMore")}
        </button>
      )}
    </section>
  );
}

function Market({ identity, data, refresh }: Props) {
  const { t, lang } = useI18n();
  const { busy, run } = useAction();
  const [price, setPrice] = useState("");
  const current = data.stats.market.price_usd_micro;
  const parsed = parseScaled(price, 6);

  return (
    <section className="admin-block" aria-labelledby="adm-market">
      <h2 id="adm-market" className="section-title">
        {t("adminMarket")}
      </h2>
      <p className="lead-sm">{t("adminMarketHint")}</p>
      <form
        className="row-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (parsed === null) return;
          void run("price", async () => {
            unwrap(await coreActor(identity).admin_set_market_price(parsed));
            setPrice("");
            await refresh();
            return t("adminPriceSet");
          });
        }}
      >
        <label className="field">
          <span>{t("adminPrice")}</span>
          <input
            inputMode="decimal"
            placeholder={current > 0n ? (Number(current) / 1e6).toString() : "0.41"}
            value={price}
            onChange={(e) => setPrice(e.target.value)}
            aria-invalid={price !== "" && parsed === null}
          />
          <small>{current > 0n ? `${t("regMarket")}: ${usd(current, lang, 4)}` : t("regNoData")}</small>
        </label>
        <button className="btn btn-primary" disabled={busy !== null || parsed === null || parsed === 0n}>
          {t("adminSetPrice")}
        </button>
      </form>
      <button
        className="btn btn-secondary"
        disabled={busy !== null}
        onClick={() =>
          run("tick", async () => {
            const r = unwrap(await coreActor(identity).admin_regulator_tick());
            await refresh();
            const msg = t("adminTickDone", { before: percent(r.k_before_ppm, lang, 1), after: percent(r.k_after_ppm, lang, 1) });
            return r.status.__kind__ === "SafeMode" ? `${msg}. ${r.status.SafeMode}` : msg;
          })
        }
      >
        {t("adminTick")}
      </button>
    </section>
  );
}

function Admins({ identity, data }: { identity: Identity; data: AppData }) {
  const { t } = useI18n();
  const { busy, run } = useAction();
  const [list, setList] = useState<string[]>([]);
  const [p, setP] = useState("");
  const load = useCallback(async () => {
    setList((await coreActor(identity).list_admins()).map((x) => x.toText()));
  }, [identity]);
  useEffect(() => {
    void load();
  }, [load]);

  let parsed: Principal | null = null;
  try {
    parsed = p.trim() ? Principal.fromText(p.trim()) : null;
  } catch {
    parsed = null;
  }

  return (
    <section className="admin-block" aria-labelledby="adm-admins">
      <h2 id="adm-admins" className="section-title">
        {t("adminAdmins")}
      </h2>
      {list.length === 0 ? (
        <p className="empty">{t("adminNoAdmins")}</p>
      ) : (
        <ul className="country-list">
          {list.map((a) => (
            <li key={a}>
              <code>{a}</code>
              {data.role.is_owner && (
                <button
                  className="btn btn-quiet"
                  disabled={busy !== null}
                  onClick={() =>
                    run(`ra-${a}`, async () => {
                      unwrap(await coreActor(identity).owner_remove_admin(Principal.fromText(a)));
                      await load();
                      return t("adminRemoved");
                    })
                  }
                >
                  {t("adminRemove")}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {data.role.is_owner ? (
        <form
          className="row-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (!parsed) return;
            const target = parsed;
            void run("add-admin", async () => {
              unwrap(await coreActor(identity).owner_add_admin(target));
              setP("");
              await load();
              return t("adminAdded");
            });
          }}
        >
          <label className="field field-wide">
            <span>{t("adminPrincipal")}</span>
            <input value={p} onChange={(e) => setP(e.target.value)} spellCheck={false} aria-invalid={p !== "" && !parsed} />
          </label>
          <button className="btn btn-secondary" disabled={busy !== null || !parsed}>
            {t("adminAddAdmin")}
          </button>
        </form>
      ) : (
        <p className="muted">{t("adminOwnerOnly")}</p>
      )}
    </section>
  );
}

type ParamKind = "pct" | "days" | "int";
type NumericParam = keyof ParamsT;
type ParamField = { key: NumericParam; kind: ParamKind; ru: string; en: string; hintRu?: string; hintEn?: string };

const PARAM_FIELDS: ParamField[] = [
  { key: "k_min_ppm", kind: "pct", ru: "Скорость генезиса: минимум", en: "Genesis rate: minimum" },
  { key: "k_max_ppm", kind: "pct", ru: "Скорость генезиса: максимум", en: "Genesis rate: maximum", hintRu: "Разница до 100% всегда идёт в казну", hintEn: "The remainder up to 100% always goes to the treasury" },
  { key: "max_step_ppm", kind: "pct", ru: "Шаг скорости за сутки", en: "Rate step per day", hintRu: "100% — без ограничения", hintEn: "100% means no limit" },
  { key: "alpha_ppm", kind: "pct", ru: "Чувствительность α", en: "Sensitivity α", hintRu: "100%: отклонение цены на 10% меняет скорость на 10%", hintEn: "100%: a 10% price gap moves the rate by 10%" },
  { key: "min_countries", kind: "int", ru: "Минимум стран в корзине", en: "Minimum countries" },
  { key: "max_basket_jump_ppm", kind: "pct", ru: "Допустимый скачок корзины", en: "Allowed basket jump", hintRu: "Больше — только с отметкой «скачок верен»", hintEn: "Larger only with the “jump is correct” mark" },
  { key: "sma_days", kind: "int", ru: "Окно средней, дней", en: "Average window, days" },
  { key: "tick_interval_secs", kind: "days", ru: "Интервал регулятора, дней", en: "Regulator interval, days" },
  { key: "price_max_age_secs", kind: "days", ru: "Цена устаревает через, дней", en: "Price goes stale after, days" },
  { key: "oracle_max_age_secs", kind: "days", ru: "Корзина устаревает через, дней", en: "Basket goes stale after, days" },
  { key: "preverify_cap_secs", kind: "days", ru: "Накопление до подтверждения, дней", en: "Accrual before verification, days" },
  { key: "registrations_per_hour", kind: "int", ru: "Регистраций в час", en: "Registrations per hour" },
];

const toText = (kind: ParamKind, v: bigint | number) =>
  kind === "pct" ? String(Number(v) / 10_000) : kind === "days" ? String(Number(v) / 86_400) : String(v);

function fromText(kind: ParamKind, s: string): bigint | null {
  if (kind === "pct") return parseScaled(s, 4); // проценты × 10⁴ = ppm
  if (kind === "days") {
    const hundredths = parseScaled(s, 2);
    return hundredths === null ? null : hundredths * 864n;
  }
  return /^\d{1,9}$/.test(s.trim()) ? BigInt(s.trim()) : null;
}

function Params({ identity, data, refresh }: Props) {
  const { t, lang } = useI18n();
  const { busy, run } = useAction();
  const p = data.stats.params;
  const ru = lang === "ru";
  const owner = data.role.is_owner;
  const initial = useCallback(
    () => Object.fromEntries(PARAM_FIELDS.map((f) => [f.key, toText(f.kind, p[f.key])])) as Record<string, string>,
    [p],
  );
  const [form, setForm] = useState<Record<string, string>>(initial);
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    if (!editing) setForm(initial());
  }, [initial, editing]);

  const parsed = PARAM_FIELDS.map((f) => ({ f, v: fromText(f.kind, form[f.key] ?? "") }));
  const invalid = parsed.some((x) => x.v === null);
  const changed = parsed.some((x) => x.v !== null && x.v !== BigInt(p[x.f.key]));

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (invalid) return;
    const next = { ...p } as unknown as Record<string, unknown>;
    parsed.forEach(({ f, v }) => {
      next[f.key] = typeof p[f.key] === "number" ? Number(v) : (v as bigint);
    });
    void run("params", async () => {
      unwrap(await coreActor(identity).owner_set_params(next as unknown as ParamsT));
      await refresh();
      setEditing(false);
      return t("adminParamsSaved");
    });
  };

  return (
    <section className="admin-block" aria-labelledby="adm-params">
      <h2 id="adm-params" className="section-title">
        {t("adminParams")}
      </h2>
      <p className="lead-sm">{owner ? t("adminParamsHintOwner") : t("adminParamsHint")}</p>
      <form className="params-form" onSubmit={submit}>
        {parsed.map(({ f, v }) => (
          <label key={f.key} className="field">
            <span>
              {ru ? f.ru : f.en}
              {f.kind === "pct" ? ", %" : ""}
            </span>
            <input
              inputMode="decimal"
              value={form[f.key] ?? ""}
              disabled={!owner || busy !== null}
              aria-invalid={v === null}
              onChange={(e) => {
                setEditing(true);
                setForm({ ...form, [f.key]: e.target.value });
              }}
            />
            {(ru ? f.hintRu : f.hintEn) && <small>{ru ? f.hintRu : f.hintEn}</small>}
          </label>
        ))}
        {owner && (
          <div className="params-actions">
            <button className="btn btn-primary" disabled={busy !== null || invalid || !changed}>
              {busy === "params" ? t("gridSaving") : t("adminParamsSave")}
            </button>
            {editing && (
              <button
                type="button"
                className="btn btn-quiet"
                onClick={() => {
                  setEditing(false);
                  setForm(initial());
                }}
              >
                {t("gridReset")}
              </button>
            )}
          </div>
        )}
      </form>
      <SavingsTermsEditor identity={identity} data={data} refresh={refresh} />
      <p className="muted params-treasury">
        {ru ? "Казна" : "Treasury"}: {timeString(data.stats.treasury_e8s, lang, 4)} TIME ·{" "}
        {ru ? "текущая скорость" : "current rate"} {percent(data.stats.k_ppm, lang, 1)}
      </p>
    </section>
  );
}

/**
 * Таблица сроков «Накопления»: доля банковской части генезиса, которая идёт бонусом.
 * Отдельная команда ядра (`owner_set_savings_terms`), но для владельца — тот же экран.
 */
function SavingsTermsEditor({ identity, data, refresh }: Props) {
  const { lang } = useI18n();
  const { busy, run } = useAction();
  const ru = lang === "ru";
  const terms = data.stats.savings_terms;
  const owner = data.role.is_owner;
  const initial = useCallback(() => terms.map((x) => String(Number(x.share_ppm) / 10_000)), [terms]);
  const [form, setForm] = useState<string[]>(initial);
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    if (!editing) setForm(initial());
  }, [initial, editing]);

  const parsed = form.map((v) => {
    const ppm = parseScaled(v, 4); // проценты × 10⁴ = ppm
    return ppm !== null && ppm <= 1_000_000n ? ppm : null;
  });
  const invalid = parsed.some((x) => x === null);
  const changed = parsed.some((x, i) => x !== null && x !== terms[i]?.share_ppm);
  const k = data.stats.k_ppm;
  const fmt = (n: number) => n.toLocaleString(ru ? "ru-RU" : "en-US", { maximumFractionDigits: 2 });
  const yearsLabel = (y: number) => (ru ? (y === 1 ? "1 год" : y < 5 ? `${y} года` : `${y} лет`) : `${y} ${y === 1 ? "year" : "years"}`);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (invalid) return;
    void run("terms", async () => {
      const next = terms.map((x, i) => ({ years: x.years, share_ppm: parsed[i] as bigint }));
      unwrap(await coreActor(identity).owner_set_savings_terms(next));
      await refresh();
      setEditing(false);
      return ru ? "Таблица сроков «Накопления» сохранена" : "Savings terms saved";
    });
  };

  return (
    <form className="terms-editor" onSubmit={submit}>
      <h3 className="sub-title">{ru ? "Сроки «Накопления»" : "Savings terms"}</h3>
      <p className="muted small">
        {ru
          ? "Какая доля банковской части генезиса (1 − скорость) идёт бонусом к вложенному времени, за весь срок. 100% — вся банковская доля."
          : "Which share of the bank's part of genesis (1 − rate) is paid as a bonus on saved time, for the whole term. 100% is the entire bank share."}
      </p>
      <table className="table">
        <thead>
          <tr>
            <th scope="col">{ru ? "Срок" : "Term"}</th>
            <th scope="col">{ru ? "Доля банковской части, %" : "Share of bank part, %"}</th>
            <th scope="col" className="num">{ru ? "Бонус при цене на цели" : "Bonus at target price"}</th>
            <th scope="col" className="num">{ru ? "Бонус сейчас" : "Bonus now"}</th>
          </tr>
        </thead>
        <tbody>
          {terms.map((t, i) => {
            const share = parsed[i] !== null ? Number(parsed[i]) / 1_000_000 : null;
            const atTarget = share !== null ? share * (1 - Number(data.stats.params.k_max_ppm) / 1_000_000) * 100 : null;
            const now = share !== null ? share * (1 - Number(k) / 1_000_000) * 100 : null;
            return (
              <tr key={t.years}>
                <td>{yearsLabel(t.years)}</td>
                <td>
                  <input
                    className="cell"
                    inputMode="decimal"
                    value={form[i] ?? ""}
                    disabled={!owner || busy !== null}
                    aria-label={`${yearsLabel(t.years)}: ${ru ? "доля, %" : "share, %"}`}
                    aria-invalid={parsed[i] === null}
                    onChange={(e) => {
                      setEditing(true);
                      const next = [...form];
                      next[i] = e.target.value;
                      setForm(next);
                    }}
                  />
                </td>
                <td className="num">{atTarget !== null ? `+${fmt(atTarget)}%` : "—"}</td>
                <td className="num">{now !== null ? `+${fmt(now)}%` : "—"}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {owner && (
        <div className="params-actions">
          <button className="btn btn-primary" disabled={busy !== null || invalid || !changed}>
            {busy === "terms" ? (ru ? "Сохраняю…" : "Saving…") : ru ? "Сохранить сроки" : "Save terms"}
          </button>
          {editing && (
            <button
              type="button"
              className="btn btn-quiet"
              onClick={() => {
                setEditing(false);
                setForm(initial());
              }}
            >
              {ru ? "Сбросить" : "Reset"}
            </button>
          )}
        </div>
      )}
    </form>
  );
}
