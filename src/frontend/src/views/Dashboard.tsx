import { useMemo, useState } from "react";
import type { Identity } from "@icp-sdk/core/agent";
import { Dial, type LiveSource } from "../components/Dial";
import { Sparkline } from "../components/Sparkline";
import { TransferPanel } from "../components/TransferPanel";
import { SavingsPanel } from "../components/SavingsPanel";
import { DonationPanel } from "../components/DonationPanel";
import { coreActor, unwrap } from "../lib/ic";
import type { AppData } from "../lib/hooks";
import { useToast } from "../lib/hooks";
import { useI18n } from "../lib/i18n";
import {
  NS_PER_MS,
  dateOnly,
  dateTime,
  duration,
  milli,
  percent,
  timeString,
  usd,
} from "../lib/format";

type Props = { identity: Identity; data: AppData; refresh: () => Promise<void> };

export function Dashboard({ identity, data, refresh }: Props) {
  const { t, lang } = useI18n();
  const toast = useToast();
  const [busy, setBusy] = useState<"start" | "claim" | null>(null);
  const { me, stats } = data;

  // Перевод серверного времени в часы браузера: снимок get_me сделан в server_time_ns.
  const source = useMemo<LiveSource>(() => {
    const serverMs = Number(me.server_time_ns / NS_PER_MS);
    const skew = data.fetchedAtMs - serverMs;
    return {
      baseE8s: me.accrued_e8s,
      atMs: data.fetchedAtMs,
      rateE8sPerHour: me.rate_e8s_per_hour,
      stopsAtMs: me.accrual_stops_at !== undefined ? Number(me.accrual_stops_at / NS_PER_MS) + skew : undefined,
    };
  }, [me, data.fetchedAtMs]);

  const act = async (kind: "start" | "claim") => {
    setBusy(kind);
    try {
      const core = coreActor(identity);
      if (kind === "start") {
        unwrap(await core.register());
      } else {
        const ok = unwrap(await core.claim());
        toast("ok", t("claimed", { amount: timeString(ok.amount_e8s, lang, 4) }));
      }
      await refresh();
    } catch (e) {
      toast("error", t("errGeneric", { message: e instanceof Error ? e.message : String(e) }));
    } finally {
      setBusy(null);
    }
  };

  if (!me.registered) {
    return (
      <main className="dashboard">
        <section className="start-panel">
          <h1 className="page-title">{t("startTitle")}</h1>
          <p className="lead">{t("startText")}</p>
          <button className="btn btn-primary btn-lg" onClick={() => act("start")} disabled={busy !== null}>
            {busy === "start" ? t("starting") : t("startButton")}
          </button>
        </section>
        <Regulator data={data} />
      </main>
    );
  }

  const stopsAtMs = source.stopsAtMs;
  const stopped = stopsAtMs !== undefined && Date.now() >= stopsAtMs;
  const rateTime = Number(me.rate_e8s_per_hour) / 1e8;

  return (
    <main className="dashboard">
      <section className="time-panel" aria-label={t("accrued")}>
        <Dial source={source} lang={lang} label={t("accrued")} />
        <p className={`rate${me.rate_e8s_per_hour === 0n ? " rate-stopped" : ""}`}>
          {me.rate_e8s_per_hour === 0n
            ? t("rateStopped")
            : t("rate", { rate: rateTime.toLocaleString(lang === "ru" ? "ru-RU" : "en-US", { maximumFractionDigits: 4 }) })}
        </p>
        <div className="claim-row">
          <button
            className="btn btn-primary btn-lg"
            onClick={() => act("claim")}
            disabled={busy !== null || !me.verified || me.claimable_e8s === 0n}
          >
            {busy === "claim"
              ? t("claiming")
              : !me.verified
                ? t("claimLocked")
                : me.claimable_e8s === 0n
                  ? t("claimNothing")
                  : t("claim")}
          </button>
        </div>
        <dl className="wallet">
          <div>
            <dt>{t("wallet")}</dt>
            <dd>{data.balance === null ? "—" : `${timeString(data.balance, lang, 4)} TIME`}</dd>
          </div>
          <div>
            <dt>{t("claimedTotal")}</dt>
            <dd>{timeString(me.claimed_e8s, lang, 4)} TIME</dd>
          </div>
        </dl>
      </section>

      <TransferPanel identity={identity} balance={data.balance} lang={lang} onDone={refresh} />
      <SavingsPanel identity={identity} me={me} kPpm={stats.k_ppm} bankSharePpm={stats.savings_bank_share_ppm} balance={data.balance} lang={lang} onDone={refresh} />
      <DonationPanel identity={identity} me={me} lang={lang} onDone={refresh} />

      <section className="path-panel" aria-labelledby="steps-title">
        <h2 id="steps-title" className="section-title">
          {t("steps")}
        </h2>
        <ol className="path">
          <li className="path-step is-done">
            <h3>{t("step1")}</h3>
            <p>{me.registered_at !== undefined && t("step1Done", { date: dateTime(me.registered_at, lang) })}</p>
          </li>
          <li className={`path-step ${me.verified ? "is-done" : stopped ? "is-blocked" : "is-current"}`}>
            <h3>{t("step2")}</h3>
            {me.verified && me.verified_at !== undefined ? (
              <p>{t("step2Done", { date: dateOnly(me.verified_at, lang) })}</p>
            ) : (
              <>
                <p className="path-emph">
                  {stopped
                    ? t("step2Stopped")
                    : t("step2Pending", { left: duration((stopsAtMs ?? 0) - Date.now(), lang) })}
                </p>
                <p className="muted">{t("step2WorldId")}</p>
              </>
            )}
          </li>
          <li className={`path-step ${me.claims > 0 ? "is-done" : me.verified ? "is-current" : ""}`}>
            <h3>{t("step3")}</h3>
            <p>{me.verified ? t("step3Done", { count: me.claims }) : t("step3Pending")}</p>
          </li>
        </ol>
      </section>

      <Regulator data={data} />

      <section className="net-panel" aria-labelledby="net-title">
        <h2 id="net-title" className="section-title">
          {t("netTitle")}
        </h2>
        <dl className="net">
          <div>
            <dt>{t("netUsers")}</dt>
            <dd>{stats.users.toLocaleString()}</dd>
          </div>
          <div>
            <dt>{t("netVerified")}</dt>
            <dd>{stats.verified.toLocaleString()}</dd>
          </div>
          <div>
            <dt>{t("netMinted")}</dt>
            <dd>{timeString(stats.minted_e8s, lang, 4)}</dd>
          </div>
          <div>
            <dt>{t("netTreasury")}</dt>
            <dd>{timeString(stats.treasury_e8s, lang, 4)}</dd>
          </div>
        </dl>
      </section>
      <BasketTable data={data} />
    </main>
  );
}

function Regulator({ data }: { data: AppData }) {
  const { t, lang } = useI18n();
  const { stats, oracle } = data;
  const reg = stats.regulator;
  const status =
    reg.status.__kind__ === "Active"
      ? t("regStatusActive")
      : reg.status.__kind__ === "SafeMode"
        ? t("regStatusSafe", { reason: reg.status.SafeMode.replace(/\.$/, "") })
        : t("regStatusNotStarted");
  const target = oracle.target_price_usd_micro;
  const price = stats.market.price_usd_micro;

  return (
    <section className="reg-panel" aria-labelledby="reg-title">
      <h2 id="reg-title" className="section-title">
        {t("regTitle")}
      </h2>
      <p className="lead-sm">{t("regLead")}</p>
      <div className="reg-grid">
        <div className="reg-speed">
          <span className="reg-label">{t("regSpeed")}</span>
          <span className="reg-big">{percent(stats.k_ppm, lang, 1)}</span>
          <Sparkline
            points={data.kHistory.map((k) => [Number(k.start_ns / NS_PER_MS), Number(k.k_ppm)])}
            step
            min={Number(stats.params.k_min_ppm)}
            max={1_000_000}
            extendToNow
            label={t("regSpeed")}
          />
        </div>
        <dl className="reg-prices">
          <div>
            <dt>{t("regTarget")}</dt>
            <dd>{target !== undefined ? usd(target, lang, 3) : t("regNoData")}</dd>
          </div>
          <div>
            <dt>{t("regMarket")}</dt>
            <dd>{price > 0n ? usd(price, lang, 3) : t("regNoData")}</dd>
          </div>
        </dl>
      </div>
      <p className={`reg-status reg-status-${reg.status.__kind__}`}>
        {status}
        {reg.last_tick_at > 0n && <span className="reg-when">{t("regLastTick", { date: dateTime(reg.last_tick_at, lang) })}</span>}
      </p>
    </section>
  );
}

function BasketTable({ data }: { data: AppData }) {
  const { t, lang } = useI18n();
  const { oracle, stats } = data;
  const days = stats.params.sma_days;
  return (
    <section className="basket-panel" aria-labelledby="basket-title">
      <h2 id="basket-title" className="section-title">
        {t("basketTitle")}
      </h2>
      <p className="lead-sm">{t("basketLead", { days })}</p>
      {oracle.countries.length === 0 ? (
        <p className="empty">{t("basketEmpty")}</p>
      ) : (
        <>
          <div className="basket-summary">
            <div>
              <span className="reg-label">{t("basketSma", { counted: oracle.sma_days_counted, days })}</span>
              <span className="reg-big">{oracle.sma_usd_micro !== undefined ? usd(oracle.sma_usd_micro, lang) : "—"}</span>
            </div>
            <div>
              <span className="reg-label">{t("basketMedian")}</span>
              <span className="reg-mid">
                {oracle.median_now_usd_micro !== undefined ? usd(oracle.median_now_usd_micro, lang) : "—"}
              </span>
            </div>
            <Sparkline
              points={oracle.history.map(([d, v]) => [Number(d) * 86_400_000, Number(v)])}
              label={t("basketTitle")}
            />
          </div>
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">{t("colCountry")}</th>
                  <th scope="col" className="num">
                    {t("colBasket")}
                  </th>
                  <th scope="col" className="num">
                    {t("colUsd")}
                  </th>
                  <th scope="col">{t("colPeriod")}</th>
                  <th scope="col">{t("colSource")}</th>
                </tr>
              </thead>
              <tbody>
                {oracle.countries.map(({ country: c, basket_usd_micro }) => (
                  <tr key={c.code}>
                    <td>
                      {c.name} <span className="muted">{c.code}</span>
                    </td>
                    <td className="num">{milli(c.basket_local_milli, lang, c.currency)}</td>
                    <td className="num">{usd(basket_usd_micro, lang)}</td>
                    <td>{c.period || dateOnly(c.updated_at, lang)}</td>
                    <td>
                      {c.source_url ? (
                        <a href={c.source_url} target="_blank" rel="noopener noreferrer">
                          {t("sourceLink")}
                        </a>
                      ) : (
                        "—"
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}
