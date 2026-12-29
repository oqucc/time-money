import { useCallback, useEffect, useMemo, useState } from "react";
import type { Identity } from "@icp-sdk/core/agent";
import { Principal } from "@icp-sdk/core/principal";
import type { AppView, CashbackView, LinkStart, MyLink, ReportView, StatsView } from "../bindings/cashback";
import { cashbackActor, unwrap } from "../lib/ic";
import type { AppData } from "../lib/hooks";
import { useToast } from "../lib/hooks";
import { useI18n } from "../lib/i18n";
import { dateTime, shortPrincipal, usd } from "../lib/format";

type Props = { identity: Identity; data: AppData };

/** Логотипы SNS отдаёт агрегатор SNS (канистра под управлением NNS). */
const logoUrl = (root: Principal) => `https://3r4gx-wqaaa-aaaaq-aaaia-cai.icp0.io/v1/sns/root/${root.toText()}/logo.png`;

function Logo({ app }: { app: AppView }) {
  const [failed, setFailed] = useState(false);
  if (failed) {
    return (
      <span className="cb-logo cb-logo-letter" aria-hidden="true">
        {(app.name || app.symbol || "?").slice(0, 1).toUpperCase()}
      </span>
    );
  }
  return <img className="cb-logo" src={logoUrl(app.root)} alt="" loading="lazy" onError={() => setFailed(true)} />;
}

const STATUS: Record<string, [string, string]> = {
  not_joined: ["не платит кешбэк", "no cashback yet"],
  joined: ["участвует", "joined"],
  paying: ["платит кешбэк", "pays cashback"],
  unpaid: ["не платит", "not paying"],
};

/**
 * «Активность = ценность»: каталог SNS-приложений, подключение своих аккаунтов
 * в приложениях и замороженный кешбэк за сожжённые циклы.
 */
export function Cashback({ identity, data }: Props) {
  const { lang } = useI18n();
  const L = (ru: string, en: string) => (lang === "ru" ? ru : en);
  const toast = useToast();
  const [catalog, setCatalog] = useState<AppView[]>([]);
  const [links, setLinks] = useState<MyLink[]>([]);
  const [cashback, setCashback] = useState<CashbackView[]>([]);
  const [isOwner, setIsOwner] = useState(false);
  const [stats, setStats] = useState<StatsView | null>(null);
  const [open, setOpen] = useState<LinkStart | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [loaded, setLoaded] = useState(false);

  const load = useCallback(async () => {
    const cb = cashbackActor(identity);
    if (!cb) return;
    const [c, l, m, o, s] = await Promise.all([cb.get_catalog(), cb.my_links(), cb.my_cashback(), cb.is_owner(), cb.get_stats()]);
    setCatalog(c);
    setLinks(l);
    setCashback(m);
    setIsOwner(o);
    setStats(s);
    setLoaded(true);
  }, [identity]);

  useEffect(() => {
    load().catch((e) => toast("error", String(e)));
  }, [load, toast]);

  const run = async (key: string, fn: () => Promise<string | void>) => {
    setBusy(key);
    try {
      const msg = await fn();
      if (msg) toast("ok", msg);
      await load();
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const linkOf = useMemo(() => new Map(links.map((l) => [l.root.toText(), l])), [links]);
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = q ? catalog.filter((a) => (a.name + " " + a.symbol).toLowerCase().includes(q)) : catalog;
    // Сначала подключённые, затем платящие, затем остальные.
    const rank = (a: AppView) => (linkOf.get(a.root.toText())?.app_principal ? 0 : a.status === "paying" || a.status === "joined" ? 1 : 2);
    return [...list].sort((a, b) => rank(a) - rank(b));
  }, [catalog, query, linkOf]);

  const toggle = (a: AppView) => {
    const l = linkOf.get(a.root.toText());
    if (l?.app_principal) {
      return run(`t:${a.root}`, async () => {
        unwrap(await cashbackActor(identity)!.unlink(a.root));
        return L(`${a.name} отключено. Кешбэк остаётся замороженным в сейфе`, `${a.name} disconnected. Cashback stays frozen in the vault`);
      });
    }
    return run(`t:${a.root}`, async () => {
      const s = unwrap(await cashbackActor(identity)!.link_start(a.root));
      setOpen(s);
    });
  };

  const check = (root: Principal) =>
    run("check", async () => {
      const l = unwrap(await cashbackActor(identity)!.link_check(root));
      setOpen(null);
      return L(`Подключено: ${l.app_name}`, `Connected: ${l.app_name}`);
    });

  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast("ok", L("Скопировано", "Copied"));
    } catch {
      /* буфер обмена недоступен */
    }
  };

  if (!cashbackActor(identity)) {
    return (
      <main className="center-msg">
        <p>{L("Реестр кешбэка ещё не подключён к этому сайту.", "The cashback registry is not connected to this site yet.")}</p>
      </main>
    );
  }

  const verified = data.me.verified;
  const openApp = open ? catalog.find((a) => a.root.toText() === open.root.toText()) : undefined;

  return (
    <main className="cashback">
      <h1 className="page-title">{L("Кешбэк за активность", "Activity cashback")}</h1>
      <p className="lead-sm">
        {L(
          "Подключите свои аккаунты в приложениях ICP. Когда вы пользуетесь приложением, оно сжигает циклы — и платит вам кешбэк своими токенами: не меньше 20% от сожжённого. Кешбэк навсегда замораживается и будет работать в маркетмейкере проекта. Мы получаем только одно число: сколько циклов сожгла ваша активность за период.",
          "Connect your accounts in ICP apps. When you use an app it burns cycles — and pays you cashback in its own tokens: at least 20% of what was burned. Cashback is frozen forever and will work in the project's market maker. We receive a single number: how many cycles your activity burned in a period.",
        )}
      </p>
      {!verified && (
        <p className="cb-warn">
          {L("Подключать приложения могут только подтверждённые люди — пройдите подтверждение в кабинете.", "Only verified people can connect apps — complete verification in your dashboard.")}
        </p>
      )}

      <section className="admin-block" aria-labelledby="cb-mine">
        <h2 id="cb-mine" className="section-title">
          {L("Мои кешбэки", "My cashback")}
        </h2>
        {cashback.length === 0 ? (
          <p className="muted">{L("Пока пусто. Подключите приложения ниже — кешбэк появится после первого отчёта приложения.", "Nothing yet. Connect apps below — cashback appears after the app's first report.")}</p>
        ) : (
          <ul className="cb-mine">
            {cashback.map((c) => (
              <li key={c.root.toText()}>
                <span className="cb-mine-name">{c.app_name}</span>
                <span className="cb-mine-amount">
                  {c.frozen_text} <small>{c.symbol}</small>
                </span>
                <span className="muted small">
                  {c.value_usd_micro > 0n ? `≈ ${usd(c.value_usd_micro, lang, 6)} · ` : ""}
                  {L("сожжено циклов", "cycles burned")}: {(Number(c.cycles_total) / 1e9).toLocaleString(lang, { maximumFractionDigits: 2 })} B (≈ {usd(c.cycles_usd_micro, lang, 6)})
                  {c.last_period ? ` · ${L("последний период", "last period")} ${c.last_period}` : ""}
                </span>
                <span className="badge">{L("заморожено", "frozen")}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {open && (
        <section className="admin-block cb-link" aria-labelledby="cb-link-title">
          <h2 id="cb-link-title" className="section-title">
            {L("Подключение", "Connecting")}: {open.app_name}
          </h2>
          {open.amount !== undefined && open.amount_text ? (
            <ol className="cb-steps">
              <li>
                {L("Откройте кошелёк в", "Open the wallet in")} <b>{open.app_name}</b>
                {openApp?.url && (
                  <>
                    {" "}
                    (<a href={openApp.url} target="_blank" rel="noreferrer">
                      {openApp.url.replace(/^https?:\/\//, "")}
                    </a>
                    )
                  </>
                )}{" "}
                {L("— именно там, где вы входите в приложение.", "— the one you sign in to the app with.")}
              </li>
              <li>
                {L("Отправьте ровно", "Send exactly")}{" "}
                <button className="chip" onClick={() => copy(open.amount_text!)}>
                  {open.amount_text} {open.symbol}
                </button>{" "}
                {L("на адрес", "to")}{" "}
                <button className="chip" onClick={() => copy(open.to.owner.toText())} title={open.to.owner.toText()}>
                  {shortPrincipal(open.to.owner.toText())}
                </button>
                <br />
                <small className="muted">
                  {L(
                    "Сумма — это код: по ней реестр узнаёт ваш перевод. Memo не нужен. Сумма остаётся в «Операционных расходах».",
                    "The amount is the code: the registry recognises your transfer by it. No memo needed. The amount goes to Operating expenses.",
                  )}
                </small>
              </li>
              <li>
                {L("Нажмите «Проверить». Индекс токена обновляется с задержкой в несколько секунд.", "Press Check. The token index updates with a few seconds' delay.")}
              </li>
            </ol>
          ) : (
            <p className="muted">
              {L(
                "Для этого токена способ «код-сумма» недоступен (нет индекса или мало знаков после запятой). Подключение возможно только через окно приложения, когда приложение добавит поддержку TIME.",
                "The amount-code method isn't available for this token (no index or too few decimals). It can be connected only through the app's window once the app supports TIME.",
              )}
            </p>
          )}
          <p className="muted small">
            {L("Код для окна приложения (если приложение поддерживает TIME):", "Code for the app window (if the app supports TIME):")}{" "}
            <button className="chip" onClick={() => copy(open.window_code)}>
              {open.window_code.slice(0, 8)}…
            </button>{" "}
            · {L("действует до", "valid until")} {dateTime(open.expires_at, lang)}
          </p>
          <div className="row-form">
            {open.amount !== undefined && (
              <button className="btn btn-primary" disabled={busy === "check"} onClick={() => check(open.root)}>
                {busy === "check" ? L("Проверяю…", "Checking…") : L("Проверить", "Check")}
              </button>
            )}
            <button className="btn btn-quiet" onClick={() => setOpen(null)}>
              {L("Закрыть", "Close")}
            </button>
          </div>
        </section>
      )}

      <section className="admin-block" aria-labelledby="cb-catalog">
        <h2 id="cb-catalog" className="section-title">
          {L("Приложения с SNS", "Apps with an SNS")}
        </h2>
        <label className="field cb-search">
          {L("Поиск", "Search")}
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={L("название или токен", "name or token")} />
        </label>
        {!loaded ? (
          <p className="muted">{L("Загружаю каталог…", "Loading the catalog…")}</p>
        ) : catalog.length === 0 ? (
          <p className="muted">{L("Каталог пуст: владелец ещё не загрузил список SNS.", "The catalog is empty: the owner hasn't loaded the SNS list yet.")}</p>
        ) : (
          <ul className="cb-grid">
            {shown.map((a) => {
              const l = linkOf.get(a.root.toText());
              const linked = !!l?.app_principal;
              const pending = !linked && !!l?.pending;
              const [ru, en] = STATUS[a.status] ?? [a.status, a.status];
              return (
                <li key={a.root.toText()} className={`cb-card${linked ? " cb-card-on" : ""}${a.stale ? " cb-card-stale" : ""}`}>
                  <label className="cb-toggle">
                    <input
                      type="checkbox"
                      checked={linked}
                      disabled={!verified || busy === `t:${a.root}`}
                      onChange={() => toggle(a)}
                      aria-label={L(`Подключить ${a.name}`, `Connect ${a.name}`)}
                    />
                    <Logo app={a} />
                    <span className="cb-card-text">
                      <span className="cb-card-name">{a.name}</span>
                      <span className="muted small">
                        {a.symbol}
                        {a.rate_bps !== undefined ? ` · ${(a.rate_bps / 100).toLocaleString(lang)}%` : ""}
                      </span>
                    </span>
                  </label>
                  <span className={`badge${a.status === "paying" ? " badge-ok" : a.status === "unpaid" ? " badge-foul" : ""}`}>{L(ru, en)}</span>
                  {linked && (
                    <span className="muted small cb-card-meta">
                      {L("аккаунт", "account")} {shortPrincipal(l!.app_principal!.toText())}
                    </span>
                  )}
                  {pending && (
                    <button className="btn btn-sm btn-secondary cb-card-meta" onClick={() => setOpen(l!.pending!)}>
                      {L("Продолжить подключение", "Continue connecting")}
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {isOwner && stats && <OwnerPanel identity={identity} catalog={catalog} stats={stats} reload={load} />}
    </main>
  );
}

function OwnerPanel({ identity, catalog, stats, reload }: { identity: Identity; catalog: AppView[]; stats: StatsView; reload: () => Promise<void> }) {
  const { lang } = useI18n();
  const L = (ru: string, en: string) => (lang === "ru" ? ru : en);
  const toast = useToast();
  const [root, setRoot] = useState("");
  const [rate, setRate] = useState("20");
  const [price, setPrice] = useState("");
  const [reporters, setReporters] = useState("");
  const [escrow, setEscrow] = useState<{ account: string; balance: string } | null>(null);
  const [reports, setReports] = useState<ReportView[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const app = catalog.find((a) => a.root.toText() === root);

  useEffect(() => {
    setEscrow(null);
    setReports([]);
    if (!app) return;
    setRate(app.rate_bps !== undefined ? String(app.rate_bps / 100) : "20");
    setPrice(app.token_usd_micro !== undefined ? String(Number(app.token_usd_micro) / 1e6) : "");
    const cb = cashbackActor(identity)!;
    cb.get_reports(app.root).then(setReports).catch(() => {});
    cb.get_escrow_account(app.root)
      .then((acc) => {
        const sub = acc.subaccount ? Array.from(acc.subaccount, (b) => b.toString(16).padStart(2, "0")).join("") : "";
        setEscrow({ account: `${acc.owner.toText()}${sub ? ` · ${L("субсчёт", "subaccount")} ${sub}` : ""}`, balance: "…" });
        return cb.escrow_balance(app.root);
      })
      .then((r) => {
        if (r.__kind__ === "Ok") setEscrow((e) => (e ? { ...e, balance: (Number(r.Ok) / 10 ** app.decimals).toLocaleString(lang, { maximumFractionDigits: app.decimals }) } : e));
      })
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [root, catalog.length]);

  const run = async (key: string, fn: () => Promise<string>) => {
    setBusy(key);
    try {
      toast("ok", await fn());
      await reload();
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const save = () =>
    run("terms", async () => {
      if (!app) throw new Error(L("Выберите приложение", "Choose an app"));
      const bps = Math.round(Number(rate.replace(",", ".")) * 100);
      const micro = BigInt(Math.round(Number(price.replace(",", ".")) * 1e6));
      const reps = reporters
        .split(/[\s,]+/)
        .filter(Boolean)
        .map((t) => Principal.fromText(t));
      unwrap(await cashbackActor(identity)!.owner_set_terms(app.root, { rate_bps: bps, token_usd_micro: micro, reporters: reps }));
      return L("Условия сохранены", "Terms saved");
    });

  return (
    <section className="admin-block" aria-labelledby="cb-owner">
      <h2 id="cb-owner" className="section-title">
        {L("Управление кешбэком", "Cashback management")}
      </h2>
      <dl className="params">
        <div>
          <dt>{L("Приложений в каталоге", "Apps in the catalog")}</dt>
          <dd>{stats.apps.toString()}</dd>
        </div>
        <div>
          <dt>{L("Участвуют", "Joined")}</dt>
          <dd>{stats.joined.toString()}</dd>
        </div>
        <div>
          <dt>{L("Привязок", "Links")}</dt>
          <dd>{stats.links.toString()}</dd>
        </div>
        <div>
          <dt>{L("Каталог обновлён", "Catalog refreshed")}</dt>
          <dd>{stats.catalog_refreshed_at > 0n ? dateTime(stats.catalog_refreshed_at, lang) : "—"}</dd>
        </div>
        <div>
          <dt>{L("Минимальная ставка", "Minimum rate")}</dt>
          <dd>{stats.settings.min_rate_bps / 100}%</dd>
        </div>
        <div>
          <dt>{L("Цена 1 T циклов", "Price of 1 T cycles")}</dt>
          <dd>{usd(stats.settings.usd_per_tcycles_micro, lang)}</dd>
        </div>
      </dl>
      <div className="row-form">
        <button
          className="btn btn-secondary"
          disabled={busy === "refresh"}
          onClick={() =>
            run("refresh", async () => {
              const n = unwrap(await cashbackActor(identity)!.admin_refresh_catalog());
              return L(`Загружено SNS: ${n}`, `SNS loaded: ${n}`);
            })
          }
        >
          {busy === "refresh" ? L("Обновляю…", "Refreshing…") : L("Обновить каталог SNS", "Refresh the SNS catalog")}
        </button>
      </div>

      <h3 className="sub-title">{L("Условия приложения (режим посредничества)", "App terms (intermediary mode)")}</h3>
      <div className="inline-form">
        <label className="field">
          {L("Приложение", "App")}
          <select className="cb-select" value={root} onChange={(e) => setRoot(e.target.value)}>
            <option value="">—</option>
            {catalog.map((a) => (
              <option key={a.root.toText()} value={a.root.toText()}>
                {a.name} ({a.symbol})
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          {L("Ставка, %", "Rate, %")}
          <input inputMode="decimal" value={rate} onChange={(e) => setRate(e.target.value)} />
          <small>{L("не ниже 20%", "at least 20%")}</small>
        </label>
        <label className="field">
          {L("Цена 1 токена, $", "Price of 1 token, $")}
          <input inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} />
          <small>{L("в тесте — вручную", "manual in the test")}</small>
        </label>
        <label className="field">
          {L("Доп. отправители отчётов", "Extra report senders")}
          <input value={reporters} onChange={(e) => setReporters(e.target.value)} placeholder="principal, …" />
          <small>{L("канистры приложения из SNS root разрешены всегда", "the app's canisters from SNS root are always allowed")}</small>
        </label>
      </div>
      <div className="row-form">
        <button className="btn btn-primary" disabled={!app || busy === "terms"} onClick={save}>
          {L("Сохранить условия", "Save terms")}
        </button>
        {app?.status !== "not_joined" && app && (
          <button
            className="btn btn-quiet"
            onClick={() =>
              run("terms", async () => {
                unwrap(await cashbackActor(identity)!.owner_set_terms(app.root, null));
                return L("Приложение выведено из программы", "App removed from the programme");
              })
            }
          >
            {L("Вывести из программы", "Remove from programme")}
          </button>
        )}
      </div>
      {app && escrow && (
        <p className="muted small">
          {L("Эскроу (сюда DAO приложения переводит бюджет кешбэка):", "Escrow (the app's DAO sends the cashback budget here):")} <code>{escrow.account}</code>
          <br />
          {L("Баланс эскроу", "Escrow balance")}: {escrow.balance} {app.symbol}
        </p>
      )}
      {app && reports.length > 0 && (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>{L("Период", "Period")}</th>
                <th>{L("Статус", "Status")}</th>
                <th>{L("Строк / подключено", "Rows / linked")}</th>
                <th>{L("Начислено / выплачено", "Due / paid")}</th>
              </tr>
            </thead>
            <tbody>
              {reports.map((r) => (
                <tr key={r.period}>
                  <td>{r.period}</td>
                  <td>{r.report.status}</td>
                  <td>
                    {r.report.entries} / {r.report.verified}
                  </td>
                  <td>
                    {(Number(r.report.due_units) / 10 ** app.decimals).toLocaleString(lang)} / {(Number(r.report.paid_units) / 10 ** app.decimals).toLocaleString(lang)} {app.symbol}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
