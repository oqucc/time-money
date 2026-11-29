import { useMemo } from "react";
import { Dial, type LiveSource } from "../components/Dial";
import { E8S } from "../lib/format";
import { useI18n } from "../lib/i18n";

export function Landing({ onSignIn, busy }: { onSignIn: () => void; busy: boolean }) {
  const { t, lang } = useI18n();
  // Демонстрация: базовая скорость 1 TIME/час с момента открытия страницы.
  const demo = useMemo<LiveSource>(() => ({ baseE8s: 0n, atMs: Date.now(), rateE8sPerHour: E8S }), []);

  return (
    <main className="landing">
      <section className="hero" aria-labelledby="hero-title">
        <div className="hero-text">
          <h1 id="hero-title" className="hero-title">
            {t("heroTitle")}
          </h1>
          <p className="hero-lead">{t("heroLead")}</p>
          <button className="btn btn-primary btn-lg" onClick={onSignIn} disabled={busy}>
            {busy ? t("signingIn") : t("signIn")}
          </button>
        </div>
        <div className="hero-dial">
          <Dial source={demo} lang={lang} label={t("heroDemoCaption")} digits={8} />
        </div>
      </section>

      <section className="how" aria-labelledby="how-title">
        <h2 id="how-title" className="section-title">
          {t("howTitle")}
        </h2>
        <ol className="how-steps">
          <li>
            <h3>{t("how1Title")}</h3>
            <p>{t("how1Text")}</p>
          </li>
          <li>
            <h3>{t("how2Title")}</h3>
            <p>{t("how2Text")}</p>
          </li>
          <li>
            <h3>{t("how3Title")}</h3>
            <p>{t("how3Text")}</p>
          </li>
        </ol>
      </section>
    </main>
  );
}
