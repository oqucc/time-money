import { useEffect, useState } from "react";
import type { Identity } from "@icp-sdk/core/agent";
import { Principal } from "@icp-sdk/core/principal";
import type { MeView, SavingPreview } from "../bindings/time_core";
import { coreActor, coreCanisterId, ledgerActor, unwrap } from "../lib/ic";
import { useToast } from "../lib/hooks";
import { dateOnly, parseScaled, timeString, tokens } from "../lib/format";

type Lang = "ru" | "en";
const LEDGER_FEE = 10_000n;

const exact = (e8s: bigint) => {
  const frac = (e8s % 100_000_000n).toString().padStart(8, "0").replace(/0+$/, "");
  return `${e8s / 100_000_000n}${frac ? `.${frac}` : ""}`;
};

/** Скорость выплаты вклада — понятнее в TIME за год, чем за час. */
function perYear(rateE8sPerHour: bigint, lang: Lang) {
  const v = (Number(rateE8sPerHour) * 8_760) / 1e8;
  const n = v.toLocaleString(lang === "ru" ? "ru-RU" : "en-US", { maximumSignificantDigits: 4 });
  return lang === "ru" ? `+${n} TIME в год` : `+${n} TIME a year`;
}

function yearsLabel(y: number, lang: Lang) {
  if (lang !== "ru") return y === 1 ? "1 year" : `${y} years`;
  const d = y % 10;
  const dd = y % 100;
  if (d === 1 && dd !== 11) return `${y} год`;
  if (d >= 2 && d <= 4 && (dd < 12 || dd > 14)) return `${y} года`;
  return `${y} лет`;
}

/** Самый длинный срок; доля банковской части генезиса = срок / 20 (как в ядре). */
export const MAX_YEARS = 20;
const QUICK_YEARS = [1, 5, 10, 15, 20];

/**
 * «Накопление»: время из кошелька вкладывается на срок и возвращается равномерно
 * за весь срок с бонусом из банка времени (сжигается сейчас — выпускается по частям).
 */
export function SavingsPanel({
  identity,
  me,
  kPpm,
  bankSharePpm,
  balance,
  lang,
  onDone,
}: {
  identity: Identity;
  me: MeView;
  kPpm: bigint;
  /** Доля банка за 20 лет сейчас: min(1 − k, запас банка), ppm (из get_stats). */
  bankSharePpm: bigint;
  balance: bigint | null;
  lang: Lang;
  onDone: () => Promise<void>;
}) {
  const L = (ru: string, en: string) => (lang === "ru" ? ru : en);
  const toast = useToast();
  const [years, setYears] = useState<number>(10);
  const [amount, setAmount] = useState("");
  const [preview, setPreview] = useState<SavingPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const e8s = parseScaled(amount, 8);
  const max = balance !== null && balance > LEDGER_FEE ? balance - LEDGER_FEE : 0n;
  const enough = e8s !== null && balance !== null && e8s + LEDGER_FEE <= balance;

  // Живой расчёт: бонус, сумма к возврату, прибавка к скорости.
  useEffect(() => {
    setPreview(null);
    setError(null);
    if (!e8s) return;
    const t = setTimeout(() => {
      coreActor(identity)
        .preview_saving(e8s, years)
        .then((r) => {
          if (r.__kind__ === "Ok") setPreview(r.Ok);
          else setError(r.Err);
        })
        .catch(() => {});
    }, 300);
    return () => clearTimeout(t);
  }, [e8s, years, identity]);

  const open = async () => {
    if (!e8s || !coreCanisterId) return;
    setBusy(true);
    try {
      const ledger = ledgerActor(identity);
      if (!ledger) throw new Error("—");
      const approve = await ledger.icrc2_approve({ spender: { owner: Principal.fromText(coreCanisterId) }, amount: e8s });
      if (approve.__kind__ === "Err") {
        throw new Error(L(`Кошелёк не разрешил списание: ${approve.Err.__kind__}`, `The wallet refused: ${approve.Err.__kind__}`));
      }
      const sv = unwrap(await coreActor(identity).open_saving(e8s, years));
      toast(
        "ok",
        L(
          `Вложено ${tokens(e8s, lang)} TIME на ${yearsLabel(years, lang)}; вернётся ${tokens(sv.saving.principal_e8s + sv.saving.bonus_e8s, lang)} TIME`,
          `Saved ${tokens(e8s, lang)} TIME for ${yearsLabel(years, lang)}; ${tokens(sv.saving.principal_e8s + sv.saving.bonus_e8s, lang)} TIME will come back`,
        ),
      );
      setAmount("");
      setConfirm(false);
      await onDone();
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
      setConfirm(false);
    } finally {
      setBusy(false);
    }
  };

  // Бонус за весь срок, %: срок / 20 × доля банка, где доля банка = min(1 − k, запас банка).
  const fullBank = Number(1_000_000n - kPpm) / 10_000; // банковская доля генезиса, %
  const bank = Number(bankSharePpm) / 10_000; // сколько из неё банк может отдать сейчас, %
  const capped = bank + 1e-9 < fullBank;
  const bonusPct = (y: number) => (bank * y) / MAX_YEARS;
  const pct = (v: number) => v.toLocaleString(lang === "ru" ? "ru-RU" : "en-US", { maximumFractionDigits: 2 });
  const nowNs = BigInt(Date.now()) * 1_000_000n;

  return (
    <section className="grow-panel" aria-labelledby="sv-title">
      <h2 id="sv-title" className="section-title">
        {L("Накопление", "Savings")}
      </h2>
      <p className="muted">
        {L(
          "Вложите время из кошелька на срок — оно вернётся к вам равномерно за весь срок, с бонусом из банка времени. Пока вложено, оно не продаётся на рынке. Досрочно забрать нельзя.",
          "Put time from your wallet aside for a term — it comes back evenly over the whole term, with a bonus from the time bank. While saved, it is off the market. No early withdrawal.",
        )}
      </p>

      {!me.verified ? (
        <p className="muted">{L("Доступно после подтверждения.", "Available after verification.")}</p>
      ) : confirm && preview ? (
        <div className="transfer-confirm" role="alertdialog" aria-labelledby="svc-title">
          <p id="svc-title" className="transfer-confirm-title">
            {L("Вложить", "Save")} <b>{tokens(preview.amount_e8s, lang)} TIME</b> {L("на", "for")} {yearsLabel(years, lang)}?
          </p>
          <p className="muted">
            {L("Вернётся", "Comes back")} {tokens(preview.total_e8s, lang)} TIME {L("равномерно до", "evenly until")} {dateOnly(preview.ends_at, lang)}.{" "}
            {L("Разрешение кошелька стоит", "The wallet approval costs")} {tokens(LEDGER_FEE, lang)} TIME.{" "}
            {L("Досрочно забрать нельзя.", "No early withdrawal.")}
          </p>
          <div className="transfer-actions">
            <button className="btn btn-quiet" onClick={() => setConfirm(false)} disabled={busy}>
              {L("Изменить", "Edit")}
            </button>
            <button className="btn btn-primary" onClick={open} disabled={busy}>
              {busy ? L("Вкладываю…", "Saving…") : L("Подтвердить", "Confirm")}
            </button>
          </div>
        </div>
      ) : (
        <form
          className="transfer-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (preview && enough) setConfirm(true);
          }}
        >
          <fieldset className="terms-years">
            <legend>{L("Срок", "Term")}</legend>
            <div className="ty-head">
              <b className="ty-years">{yearsLabel(years, lang)}</b>
              <span className="ty-bonus">
                {L("бонус", "bonus")} +{pct(bonusPct(years))}%
              </span>
            </div>
            <input
              type="range"
              min={1}
              max={MAX_YEARS}
              step={1}
              value={years}
              onChange={(e) => setYears(Number(e.target.value))}
              aria-label={L("Срок в годах", "Term in years")}
              aria-valuetext={`${yearsLabel(years, lang)}, ${L("бонус", "bonus")} ${pct(bonusPct(years))}%`}
            />
            <div className="ty-quick">
              {QUICK_YEARS.map((y) => (
                <button key={y} type="button" className={`chip${years === y ? " is-on" : ""}`} aria-pressed={years === y} onClick={() => setYears(y)}>
                  {yearsLabel(y, lang)}
                </button>
              ))}
            </div>
            <small className="muted">
              {L(
                `Каждый год срока даёт одинаково: +${pct(bonusPct(1))}% (1/20 доли банка времени, сейчас ${pct(bank)}%). 20 лет — вся доля банка.`,
                `Every year of the term earns the same: +${pct(bonusPct(1))}% (1/20 of the time bank share, now ${pct(bank)}%). 20 years — the whole bank share.`,
              )}
              {capped &&
                " " +
                  L(
                    `Доля банка в генезисе сейчас ${pct(fullBank)}%, но бонус ограничен запасом банка времени — чтобы его хватило всем, даже если всё время в обороте вложат на 20 лет.`,
                    `The bank's share of genesis is ${pct(fullBank)}% now, but the bonus is capped by the time bank's reserve, so it would cover everyone even if all time in circulation were saved for 20 years.`,
                  )}
            </small>
          </fieldset>
          <label className="field">
            <span>{L("Сколько вложить, TIME", "Amount, TIME")}</span>
            <span className="amount-row">
              <input inputMode="decimal" value={amount} placeholder="1" onChange={(e) => setAmount(e.target.value)} aria-invalid={!!amount.trim() && (e8s === null || !enough)} />
              <button type="button" className="btn btn-quiet btn-sm" disabled={max === 0n} onClick={() => setAmount(exact(max))}>
                {L("Всё", "Max")}
              </button>
            </span>
            <small>
              {L("В кошельке", "In wallet")} {balance === null ? "—" : `${timeString(balance, lang, 4)} TIME`}
            </small>
          </label>
          {preview && (
            <dl className="sv-preview">
              <div>
                <dt>{L("Бонус", "Bonus")}</dt>
                <dd>+{tokens(preview.bonus_e8s, lang)} TIME</dd>
              </div>
              <div>
                <dt>{L("Вернётся", "Comes back")}</dt>
                <dd>{tokens(preview.total_e8s, lang)} TIME</dd>
              </div>
              <div>
                <dt>{L("Будет приходить", "Will arrive")}</dt>
                <dd>{perYear(preview.rate_e8s_per_hour, lang)}</dd>
              </div>
              <div>
                <dt>{L("До", "Until")}</dt>
                <dd>{dateOnly(preview.ends_at, lang)}</dd>
              </div>
            </dl>
          )}
          {preview?.limited_by && <p className="muted small">{preview.limited_by}</p>}
          {(error || (e8s !== null && !enough)) && (
            <p className="transfer-problem" role="alert">
              {error ?? L("Не хватает TIME с учётом комиссии за разрешение", "Not enough TIME including the approval fee")}
            </p>
          )}
          <button className="btn btn-primary" disabled={!preview || !enough}>
            {L("Вложить", "Save")}
          </button>
        </form>
      )}

      {me.savings.length > 0 && (
        <ul className="sv-list" aria-label={L("Мои накопления", "My savings")}>
          {me.savings.map(({ saving: s, rate_e8s_per_hour }) => {
            const total = s.principal_e8s + s.bonus_e8s;
            const share = total > 0n ? Number((s.paid_e8s * 1000n) / total) / 10 : 0;
            const left = s.end > nowNs ? s.end : nowNs;
            return (
              <li key={s.id.toString()} className="sv-item">
                <div className="sv-row">
                  <b>{tokens(total, lang)} TIME</b>
                  <span className="muted">
                    {yearsLabel(s.years, lang)} · {L("до", "until")} {dateOnly(left, lang)} · {perYear(rate_e8s_per_hour, lang)}
                  </span>
                </div>
                <div className="sv-bar" role="progressbar" aria-valuenow={share} aria-valuemin={0} aria-valuemax={100} aria-label={L("Вернулось", "Returned")}>
                  <span style={{ width: `${share}%` }} />
                </div>
                <small className="muted">
                  {L("Вернулось", "Returned")} {tokens(s.paid_e8s, lang)} {L("из", "of")} {tokens(total, lang)} TIME · {L("вложено", "saved")} {tokens(s.principal_e8s, lang)} + {L("бонус", "bonus")} {tokens(s.bonus_e8s, lang)}
                </small>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
