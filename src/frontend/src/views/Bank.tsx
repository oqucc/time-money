import { useCallback, useEffect, useState, type FormEvent } from "react";
import type { Identity } from "@icp-sdk/core/agent";
import { Principal } from "@icp-sdk/core/principal";
import type { GameStats } from "../bindings/game_pineapple";
import type { OpexSpend } from "../bindings/time_core";
import { coreActor, gameActor, ledgerActor, unwrap } from "../lib/ic";
import type { AppData } from "../lib/hooks";
import { useToast } from "../lib/hooks";
import { useI18n } from "../lib/i18n";
import { dateTime, dayToDate, parseScaled, shortPrincipal, timeString, usd } from "../lib/format";

type Props = { identity: Identity; data: AppData; refresh: () => Promise<void> };

/** 1T циклов = 1 XDR; курс XDR к доллару — приблизительно, для оценки. */
const USD_PER_TRILLION_CYCLES = 1.37;

/**
 * Банк времени: казна (невыпущенная доля генезиса) и «Операционные расходы» —
 * счёт, куда игры пересылают плату за работу канистр и откуда оплачиваются расходы.
 */
export function Bank({ identity, data, refresh }: Props) {
  const { lang } = useI18n();
  const L = (ru: string, en: string) => (lang === "ru" ? ru : en);
  const toast = useToast();
  const [opexBalance, setOpexBalance] = useState<bigint | null>(null);
  const [journal, setJournal] = useState<OpexSpend[]>([]);
  const [game, setGame] = useState<GameStats | null>(null);
  const [gameOwner, setGameOwner] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    const core = coreActor(identity);
    const ledger = ledgerActor(identity);
    const g = gameActor(identity);
    const account = await core.get_opex_account();
    const [bal, j, gs, own] = await Promise.all([
      ledger ? ledger.icrc1_balance_of(account) : Promise.resolve(null),
      core.get_opex_journal(0n, 50n),
      g ? g.get_game_stats() : Promise.resolve(null),
      g ? g.is_owner() : Promise.resolve(false),
    ]);
    setOpexBalance(bal);
    setJournal(j);
    setGame(gs);
    setGameOwner(own);
  }, [identity]);

  useEffect(() => {
    load().catch((e) => toast("error", String(e)));
  }, [load, toast]);

  const run = async (key: string, fn: () => Promise<string>) => {
    setBusy(key);
    try {
      toast("ok", await fn());
      await load();
      await refresh();
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const days = game ? [...game.days].reverse() : [];
  // Расход циклов за день = баланс в начале дня − баланс в начале следующего.
  const burns = days.slice(0, -1).map((d, i) => ({ day: d.day, hands: d.hands, burn: d.cycles_at_start - days[i + 1].cycles_at_start }));
  const lastBurn = burns.length ? burns[burns.length - 1] : null;
  const price = data.stats.market.price_usd_micro;
  const feePerHand = game ? game.settings.fee_per_player_e8s * 2n : 0n;
  const feeUsd = price > 0n ? Number(feePerHand) / 1e8 * (Number(price) / 1e6) : null;
  const costPerHandUsd = lastBurn && lastBurn.hands > 0n && lastBurn.burn > 0n ? Number(lastBurn.burn) / Number(lastBurn.hands) / 1e12 * USD_PER_TRILLION_CYCLES : null;
  const maxFees = days.reduce((m, d) => (d.fees_e8s > m ? d.fees_e8s : m), 1n);

  return (
    <main className="bank">
      <h1 className="page-title">{L("Банк времени", "Time bank")}</h1>

      <div className="bank-grid">
        <section className="admin-block" aria-labelledby="b-treasury">
          <h2 id="b-treasury" className="section-title">
            {L("Казна", "Treasury")}
          </h2>
          <p className="wallet-big">
            {timeString(data.stats.treasury_e8s, lang, 4)} <small>TIME</small>
          </p>
          <p className="muted">
            {L(
              "Часть генезиса, которую регулятор оставил проекту, когда цена TIME ниже стоимости корзины. Это невыпущенный счётчик: токены выпускаются только отдельным решением.",
              "The share of genesis the regulator keeps for the project when TIME trades below the basket. It is an unminted counter: tokens are minted only by a separate decision.",
            )}
          </p>
        </section>

        <section className="admin-block" aria-labelledby="b-opex">
          <h2 id="b-opex" className="section-title">
            {L("Операционные расходы", "Operating expenses")}
          </h2>
          <p className="wallet-big">
            {opexBalance !== null ? timeString(opexBalance, lang, 4) : "—"} <small>TIME</small>
          </p>
          <p className="muted">
            {L(
              "Сюда игры пересылают плату за раздачи — только на работу канистр, без комиссии казино. Отсюда оплачиваются расходы; каждый платёж — в журнале ниже.",
              "Games forward their per-hand fee here — canister costs only, no house edge. Expenses are paid from here; every payment is in the journal below.",
            )}
          </p>
        </section>
      </div>

      <section className="admin-block" aria-labelledby="b-growth">
        <h2 id="b-growth" className="section-title">
          {L("Накопления и пожертвования", "Savings and donations")}
        </h2>
        <dl className="params">
          <div>
            <dt>{L("Во вкладах, ещё вернётся", "In savings, still to return")}</dt>
            <dd>{timeString(data.stats.savings_outstanding_e8s, lang, 4)} TIME</dd>
          </div>
          <div>
            <dt>{L("Вложено всего (ушло с рынка)", "Saved in total (taken off the market)")}</dt>
            <dd>{timeString(data.stats.savings_principal_e8s, lang, 4)} TIME</dd>
          </div>
          <div>
            <dt>{L("Бонусы из банка", "Bonuses from the bank")}</dt>
            <dd>{timeString(data.stats.savings_bonus_e8s, lang, 4)} TIME</dd>
          </div>
          <div>
            <dt>{L("Вкладов открыто", "Savings opened")}</dt>
            <dd>{data.stats.savings_opened.toString()}</dd>
          </div>
          <div>
            <dt>{L("Подарено банку", "Donated to the bank")}</dt>
            <dd>{timeString(data.stats.donated_e8s, lang, 4)} TIME</dd>
          </div>
          <div>
            <dt>{L("Дарят сейчас", "Donating now")}</dt>
            <dd>{data.stats.donors.toString()}</dd>
          </div>
        </dl>
      </section>

      {game && (
        <section className="admin-block" aria-labelledby="b-income">
          <h2 id="b-income" className="section-title">
            {L("Поступления от игр", "Income from games")}
          </h2>
          <dl className="params">
            <div>
              <dt>{L("Раздач сыграно", "Hands played")}</dt>
              <dd>{game.totals.hands.toString()}</dd>
            </div>
            <div>
              <dt>{L("Собрано платы", "Fees collected")}</dt>
              <dd>{timeString(game.totals.fees_collected_e8s, lang, 4)} TIME</dd>
            </div>
            <div>
              <dt>{L("Переслано в банк", "Forwarded to the bank")}</dt>
              <dd>{timeString(game.totals.fees_forwarded_e8s, lang, 4)} TIME</dd>
            </div>
            <div>
              <dt>{L("Ждёт пересылки", "Awaiting forwarding")}</dt>
              <dd>{timeString(game.totals.fees_pending_e8s, lang, 4)} TIME</dd>
            </div>
            <div>
              <dt>{L("Комиссии леджера за пересылки", "Ledger fees on forwards")}</dt>
              <dd>{timeString(game.totals.forward_ledger_fees_e8s, lang, 4)} TIME</dd>
            </div>
            <div>
              <dt>{L("Столов сейчас", "Tables now")}</dt>
              <dd>{game.tables_active.toString()}</dd>
            </div>
          </dl>

          {days.length > 0 && (
            <div className="fee-bars" role="img" aria-label={L("Плата по дням", "Fees by day")}>
              {days.slice(-30).map((d) => (
                <span key={d.day.toString()} className="fee-bar" title={`${dayToDate(d.day, lang)}: ${timeString(d.fees_e8s, lang, 4)} TIME, ${d.hands} ${L("разд.", "hands")}`}>
                  <span style={{ height: `${Math.max(2, (Number(d.fees_e8s) / Number(maxFees)) * 100)}%` }} />
                </span>
              ))}
            </div>
          )}

          <h3 className="sub-title">{L("Покрывает ли плата работу канистры", "Does the fee cover the canister's work")}</h3>
          <dl className="params">
            <div>
              <dt>{L("Циклов у канистры игры", "Game canister cycles")}</dt>
              <dd>{(Number(game.cycles_balance) / 1e12).toFixed(3)} T</dd>
            </div>
            <div>
              <dt>{L("Расход за последний полный день", "Burn on the last full day")}</dt>
              <dd>{lastBurn ? `${(Number(lastBurn.burn) / 1e9).toFixed(1)} B · ${lastBurn.hands} ${L("разд.", "hands")}` : L("нужны сутки данных", "needs a day of data")}</dd>
            </div>
            <div>
              <dt>{L("Себестоимость раздачи", "Cost per hand")}</dt>
              <dd>{costPerHandUsd !== null ? `≈ ${usd(Math.round(costPerHandUsd * 1e6), lang, 5)}` : "—"}</dd>
            </div>
            <div>
              <dt>{L("Плата за раздачу (оба игрока)", "Fee per hand (both players)")}</dt>
              <dd>
                {timeString(feePerHand, lang, 4)} TIME{feeUsd !== null ? ` ≈ ${usd(Math.round(feeUsd * 1e6), lang, 5)}` : ""}
              </dd>
            </div>
          </dl>
          <p className="muted small">
            {L(
              "Оценка: 1 трлн циклов ≈ 1,37 $; цена TIME — рыночная из раздела регулятора. В расход канистры входит и хранение, поэтому при малом числе раздач себестоимость раздачи завышена.",
              "Estimate: 1T cycles ≈ $1.37; TIME price is the market price from the regulator. Canister burn includes storage, so with few hands the per-hand cost is overstated.",
            )}
          </p>

          {game.forwards.length > 0 && (
            <table className="table">
              <caption className="sr-only">{L("Пересылки в банк", "Forwards to the bank")}</caption>
              <thead>
                <tr>
                  <th scope="col">{L("Когда", "When")}</th>
                  <th scope="col" className="num">TIME</th>
                  <th scope="col" className="num">{L("Блок леджера", "Ledger block")}</th>
                </tr>
              </thead>
              <tbody>
                {game.forwards.map((f) => (
                  <tr key={f.block_index.toString()}>
                    <td>{dateTime(f.at, lang)}</td>
                    <td className="num">{timeString(f.amount_e8s, lang, 4)}</td>
                    <td className="num">{f.block_index.toString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {gameOwner && (
            <button
              className="btn btn-secondary"
              disabled={busy !== null || game.totals.fees_pending_e8s <= game.settings.ledger_fee_e8s}
              onClick={() =>
                run("fwd", async () => {
                  const f = unwrap(await gameActor(identity)!.owner_forward_fees());
                  return L(`Переслано ${timeString(f.amount_e8s, lang, 4)} TIME`, `Forwarded ${timeString(f.amount_e8s, lang, 4)} TIME`);
                })
              }
            >
              {L("Переслать накопленную плату сейчас", "Forward accumulated fees now")}
            </button>
          )}
        </section>
      )}

      <section className="admin-block" aria-labelledby="b-journal">
        <h2 id="b-journal" className="section-title">
          {L("Журнал расходов", "Expense journal")}
        </h2>
        {journal.length === 0 ? (
          <p className="muted">{L("Расходов пока не было.", "No expenses yet.")}</p>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th scope="col">{L("Когда", "When")}</th>
                <th scope="col">{L("Назначение", "Purpose")}</th>
                <th scope="col">{L("Кому", "To")}</th>
                <th scope="col" className="num">TIME</th>
              </tr>
            </thead>
            <tbody>
              {journal.map((j) => (
                <tr key={j.id.toString()}>
                  <td>{dateTime(j.at, lang)}</td>
                  <td>{j.purpose}</td>
                  <td>
                    <code>{shortPrincipal(j.to_owner.toText())}</code>
                  </td>
                  <td className="num">{timeString(j.amount_e8s, lang, 4)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {data.role.is_owner && <PayForm busy={busy !== null} lang={lang} onPay={(to, amount, purpose) =>
          run("pay", async () => {
            unwrap(await coreActor(identity).owner_opex_pay({ owner: to }, amount, purpose));
            return L("Расход оплачен и записан в журнал", "Expense paid and recorded");
          })
        } />}
      </section>
    </main>
  );
}

function PayForm({ busy, lang, onPay }: { busy: boolean; lang: "ru" | "en"; onPay: (to: Principal, amount: bigint, purpose: string) => void }) {
  const L = (ru: string, en: string) => (lang === "ru" ? ru : en);
  const [to, setTo] = useState("");
  const [amount, setAmount] = useState("");
  const [purpose, setPurpose] = useState("");
  let principal: Principal | null = null;
  try {
    principal = to.trim() ? Principal.fromText(to.trim()) : null;
  } catch {
    principal = null;
  }
  const e8s = parseScaled(amount, 8);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (principal && e8s && purpose.trim()) onPay(principal, e8s, purpose.trim());
  };
  return (
    <form className="pay-form" onSubmit={submit}>
      <h3 className="sub-title">{L("Оплатить расход", "Pay an expense")}</h3>
      <label className="field">
        <span>{L("Получатель (principal)", "Recipient (principal)")}</span>
        <input value={to} onChange={(e) => setTo(e.target.value)} aria-invalid={to !== "" && !principal} />
      </label>
      <label className="field">
        <span>{L("Сумма, TIME", "Amount, TIME")}</span>
        <input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} aria-invalid={amount !== "" && !e8s} />
      </label>
      <label className="field">
        <span>{L("Назначение", "Purpose")}</span>
        <input value={purpose} maxLength={200} placeholder={L("Например: циклы для канистры игры", "E.g. cycles for the game canister")} onChange={(e) => setPurpose(e.target.value)} />
      </label>
      <button className="btn btn-primary" disabled={busy || !principal || !e8s || !purpose.trim()}>
        {L("Оплатить", "Pay")}
      </button>
    </form>
  );
}
