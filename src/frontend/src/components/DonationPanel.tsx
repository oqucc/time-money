import { useEffect, useState } from "react";
import type { Identity } from "@icp-sdk/core/agent";
import type { MeView } from "../bindings/time_core";
import { coreActor, unwrap } from "../lib/ic";
import { useToast } from "../lib/hooks";

type Lang = "ru" | "en";
const HOURS_PER_MONTH = 730;
const HOURS_PER_YEAR = 8_760;

/** Подаренное время в годах и месяцах: «1 год 3 месяца», «5 месяцев». */
export function donatedText(hours: number, lang: Lang): string {
  const years = Math.floor(hours / HOURS_PER_YEAR);
  const months = Math.floor((hours - years * HOURS_PER_YEAR) / HOURS_PER_MONTH);
  const ru = lang === "ru";
  const y = (n: number) => (ru ? `${n} ${n % 10 === 1 && n % 100 !== 11 ? "год" : [2, 3, 4].includes(n % 10) && ![12, 13, 14].includes(n % 100) ? "года" : "лет"}` : `${n} ${n === 1 ? "year" : "years"}`);
  const m = (n: number) => (ru ? `${n} ${n % 10 === 1 && n % 100 !== 11 ? "месяц" : [2, 3, 4].includes(n % 10) && ![12, 13, 14].includes(n % 100) ? "месяца" : "месяцев"}` : `${n} ${n === 1 ? "month" : "months"}`);
  const parts = [years ? y(years) : "", months ? m(months) : ""].filter(Boolean);
  return parts.join(" ");
}

/**
 * Пожертвования: доля поступающего времени (генезис + «Накопления»), которую
 * человек дарит банку времени. Подаренное — основа статуса донора и силы голоса.
 */
export function DonationPanel({ identity, me, lang, onDone }: { identity: Identity; me: MeView; lang: Lang; onDone: () => Promise<void> }) {
  const L = (ru: string, en: string) => (lang === "ru" ? ru : en);
  const toast = useToast();
  const saved = Number(me.donation_ppm) / 10_000;
  const [pct, setPct] = useState(saved);
  const [busy, setBusy] = useState(false);
  useEffect(() => setPct(saved), [saved]);

  const hours = Number(me.donated_e8s) / 1e8; // 1 TIME = 1 час
  const status = donatedText(hours, lang);
  // Скорость до пожертвования = чистая / (1 − доля).
  const gross = saved < 100 ? Number(me.rate_e8s_per_hour) / 1e8 / (1 - saved / 100) : null;
  const giving = gross !== null ? (gross * pct) / 100 : null;

  const save = async () => {
    setBusy(true);
    try {
      unwrap(await coreActor(identity).set_donation(BigInt(Math.round(pct * 10_000))));
      toast("ok", pct > 0 ? L(`Теперь вы дарите проекту ${pct}% своего времени`, `You now give ${pct}% of your time to the project`) : L("Пожертвования выключены", "Donations turned off"));
      await onDone();
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="grow-panel" aria-labelledby="dn-title">
      <h2 id="dn-title" className="section-title">
        {L("Пожертвования", "Donations")}
      </h2>
      <p className="muted">
        {L(
          "Дарите банку времени часть своего поступающего времени. Подаренные часы определяют статус донора и силу вашего голоса в будущем DAO проекта.",
          "Give part of your incoming time to the time bank. Donated hours set your donor status and your voting weight in the project's future DAO.",
        )}
      </p>
      {!me.verified ? (
        <p className="muted">{L("Доступно после подтверждения.", "Available after verification.")}</p>
      ) : (
        <>
          <label className="field">
            <span>
              {L("Дарить проекту", "Give to the project")}: <b className="dn-pct">{pct}%</b>
              {giving !== null && pct > 0 && (
                <> · ≈ {giving.toLocaleString(lang === "ru" ? "ru-RU" : "en-US", { maximumFractionDigits: 4 })} TIME/{L("ч", "h")}</>
              )}
            </span>
            <input type="range" min={0} max={100} step={1} value={pct} onChange={(e) => setPct(Number(e.target.value))} />
          </label>
          <button className="btn btn-primary" onClick={save} disabled={busy || pct === saved}>
            {busy ? L("Сохраняю…", "Saving…") : L("Сохранить", "Save")}
          </button>
        </>
      )}
      <dl className="dn-stats">
        <div>
          <dt>{L("Подарено проекту", "Given to the project")}</dt>
          <dd>{hours.toLocaleString(lang === "ru" ? "ru-RU" : "en-US", { maximumFractionDigits: 2 })} {L("ч", "h")}</dd>
        </div>
        <div>
          <dt>{L("Статус донора", "Donor status")}</dt>
          <dd>{status ? `${L("Донор", "Donor")}: ${status}` : L("меньше месяца", "under a month")}</dd>
        </div>
        <div>
          <dt>{L("Сила голоса", "Voting weight")}</dt>
          <dd>{hours.toLocaleString(lang === "ru" ? "ru-RU" : "en-US", { maximumFractionDigits: 2 })}</dd>
        </div>
      </dl>
    </section>
  );
}
