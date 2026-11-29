import { useCallback, useEffect, useState, type FormEvent } from "react";
import type { Identity } from "@icp-sdk/core/agent";
import { Principal } from "@icp-sdk/core/principal";
import { coreActor, unwrap } from "../lib/ic";
import type { AppData } from "../lib/hooks";
import { useToast } from "../lib/hooks";
import { useI18n } from "../lib/i18n";
import type { CountryInput, UserRow } from "../bindings/time_core";
import { dateTime, milli, parseScaled, percent, shortPrincipal, timeString, usd } from "../lib/format";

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
      <Basket identity={identity} data={data} refresh={refresh} />
      <Admins identity={identity} data={data} />
      <Params data={data} />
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

const emptyCountry = {
  code: "",
  name: "",
  currency: "",
  basket: "",
  fx: "",
  period: "",
  source_url: "",
  source_sha256: "",
};

function Basket({ identity, data, refresh }: Props) {
  const { t, lang } = useI18n();
  const { busy, run } = useAction();
  const [f, setF] = useState(emptyCountry);
  const [force, setForce] = useState(false);
  const set = (k: keyof typeof emptyCountry) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });

  const basket = parseScaled(f.basket, 3);
  const fx = parseScaled(f.fx, 6);
  const valid = /^[A-Z]{2,3}$/.test(f.code) && /^[A-Z]{3}$/.test(f.currency) && f.name.trim() && basket && fx;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!valid || !basket || !fx) return;
    const input: CountryInput = {
      code: f.code,
      name: f.name,
      currency: f.currency,
      basket_local_milli: basket,
      local_per_usd_micro: fx,
      period: f.period,
      source_url: f.source_url.trim(),
      source_sha256: f.source_sha256.trim(),
    };
    void run("country", async () => {
      unwrap(await coreActor(identity).oracle_upsert_country(input, force));
      setF(emptyCountry);
      setForce(false);
      await refresh();
      return t("adminCountrySaved");
    });
  };

  return (
    <section className="admin-block" aria-labelledby="adm-basket">
      <h2 id="adm-basket" className="section-title">
        {t("adminBasket")}
      </h2>
      <p className="lead-sm">{t("adminBasketHint")}</p>
      {data.oracle.countries.length > 0 && (
        <ul className="country-list">
          {data.oracle.countries.map(({ country: c, basket_usd_micro }) => (
            <li key={c.code}>
              <span>
                <strong>{c.code}</strong> {c.name}
              </span>
              <span className="muted">
                <span>{milli(c.basket_local_milli, lang, c.currency)}</span>
                <span>{usd(basket_usd_micro, lang)}</span>
              </span>
              <span className="country-actions">
                <button
                  className="btn btn-quiet"
                  onClick={() =>
                    setF({
                      code: c.code,
                      name: c.name,
                      currency: c.currency,
                      basket: (Number(c.basket_local_milli) / 1000).toString(),
                      fx: (Number(c.local_per_usd_micro) / 1e6).toString(),
                      period: c.period,
                      source_url: c.source_url,
                      source_sha256: c.source_sha256,
                    })
                  }
                >
                  {t("adminEdit")}
                </button>
                <button
                  className="btn btn-quiet"
                  disabled={busy !== null}
                  onClick={() =>
                    run(`rm-${c.code}`, async () => {
                      unwrap(await coreActor(identity).oracle_remove_country(c.code));
                      await refresh();
                      return t("adminRemoved");
                    })
                  }
                >
                  {t("adminRemove")}
                </button>
              </span>
            </li>
          ))}
        </ul>
      )}
      <form className="grid-form" onSubmit={submit}>
        <label className="field">
          <span>{t("adminCode")}</span>
          <input value={f.code} onChange={(e) => setF({ ...f, code: e.target.value.toUpperCase() })} placeholder="MX" maxLength={3} required />
        </label>
        <label className="field field-wide">
          <span>{t("adminName")}</span>
          <input value={f.name} onChange={set("name")} placeholder="Мексика" maxLength={64} required />
        </label>
        <label className="field">
          <span>{t("adminCurrency")}</span>
          <input value={f.currency} onChange={(e) => setF({ ...f, currency: e.target.value.toUpperCase() })} placeholder="MXN" maxLength={3} required />
        </label>
        <label className="field">
          <span>{t("adminBasketLocal")}</span>
          <input inputMode="decimal" value={f.basket} onChange={set("basket")} placeholder="2590.51" aria-invalid={f.basket !== "" && !basket} required />
        </label>
        <label className="field">
          <span>{t("adminFx")}</span>
          <input inputMode="decimal" value={f.fx} onChange={set("fx")} placeholder="18.5" aria-invalid={f.fx !== "" && !fx} required />
          {basket && fx ? <small>≈ {usd((basket * 1_000_000_000n) / fx, lang)}</small> : null}
        </label>
        <label className="field">
          <span>{t("adminPeriod")}</span>
          <input value={f.period} onChange={set("period")} placeholder="2026-10" maxLength={16} />
        </label>
        <label className="field field-wide">
          <span>{t("adminSourceUrl")}</span>
          <input type="url" value={f.source_url} onChange={set("source_url")} placeholder="https://www.inegi.org.mx/…" maxLength={512} />
        </label>
        <label className="field field-wide">
          <span>{t("adminSourceHash")}</span>
          <input value={f.source_sha256} onChange={set("source_sha256")} maxLength={64} spellCheck={false} />
        </label>
        <label className="check">
          <input type="checkbox" checked={force} onChange={(e) => setForce(e.target.checked)} />
          <span>{t("adminForce")}</span>
        </label>
        <button className="btn btn-primary" disabled={busy !== null || !valid}>
          {t("adminSaveCountry")}
        </button>
      </form>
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

function Params({ data }: { data: AppData }) {
  const { t, lang } = useI18n();
  const p = data.stats.params;
  const ru = lang === "ru";
  const d = ru ? "дн" : "d";
  const days = (s: bigint) => `${Number(s) / 86_400} ${d}`;
  const rows: [string, string][] = [
    [ru ? "Чувствительность α" : "Sensitivity α", percent(p.alpha_ppm, lang, 0)],
    [ru ? "Скорость: мин. и макс." : "Rate: min and max", `${percent(p.k_min_ppm, lang)} / ${percent(p.k_max_ppm, lang)}`],
    [ru ? "Шаг скорости" : "Rate step", percent(p.max_step_ppm, lang, 1)],
    [ru ? "Интервал регулятора" : "Regulator interval", days(p.tick_interval_secs)],
    [ru ? "Окно средней" : "Average window", `${p.sma_days} ${d}`],
    [ru ? "Минимум стран" : "Minimum countries", String(p.min_countries)],
    [ru ? "Допустимый скачок корзины" : "Allowed basket jump", percent(p.max_basket_jump_ppm, lang)],
    [ru ? "Накопление до подтверждения" : "Accrual before verification", days(p.preverify_cap_secs)],
    [ru ? "Регистраций в час" : "Registrations per hour", String(p.registrations_per_hour)],
    [ru ? "Казна" : "Treasury", `${timeString(data.stats.treasury_e8s, lang, 4)} TIME`],
  ];
  return (
    <section className="admin-block" aria-labelledby="adm-params">
      <h2 id="adm-params" className="section-title">
        {t("adminParams")}
      </h2>
      <p className="lead-sm">{t("adminParamsHint")}</p>
      <dl className="params">
        {rows.map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
