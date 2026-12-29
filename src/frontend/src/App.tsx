import { useEffect, useState } from "react";
import { cashbackCanisterId, coreCanisterId, credentialStorage } from "./lib/ic";
import { useAppData, useSession, useToast } from "./lib/hooks";
import { useI18n } from "./lib/i18n";
import { shortPrincipal } from "./lib/format";
import { Landing } from "./views/Landing";
import { Dashboard } from "./views/Dashboard";
import { Admin } from "./views/Admin";
import { Games } from "./views/Games";
import { Bank } from "./views/Bank";
import { Cashback } from "./views/Cashback";

type Route = "home" | "admin" | "games" | "bank" | "cashback";
const ROUTES: Record<string, Route> = { "#/admin": "admin", "#/games": "games", "#/bank": "bank", "#/cashback": "cashback" };
const readRoute = (): Route => ROUTES[location.hash] ?? "home";

export function App() {
  const { t, lang, setLang } = useI18n();
  const toast = useToast();
  const { session, signIn, signOut, busy } = useSession();
  const identity = session.status === "signed-in" ? session.identity : null;
  const { data, error, refresh } = useAppData(session.status === "signed-in" ? identity : null);
  const [route, setRoute] = useState<Route>(readRoute);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    const on = () => setRoute(readRoute());
    addEventListener("hashchange", on);
    return () => removeEventListener("hashchange", on);
  }, []);

  useEffect(() => credentialStorage.onFallback(() => toast("error", t("storageStuck"))), [toast, t]);

  const handleSignIn = async () => {
    try {
      await signIn();
    } catch (e) {
      toast("error", t("errGeneric", { message: e instanceof Error ? e.message : String(e) }));
    }
  };

  const copyPrincipal = async (p: string) => {
    try {
      await navigator.clipboard.writeText(p);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* буфер обмена недоступен */
    }
  };

  return (
    <div className="app">
      <header className="topbar">
        <a href="#/" className="brand" aria-label={t("brand")}>
          <svg viewBox="0 0 64 64" aria-hidden="true" className="brand-mark">
            <circle cx="32" cy="32" r="22" fill="none" stroke="currentColor" strokeOpacity=".25" strokeWidth="7" />
            <path d="M32 10 A22 22 0 1 1 11.5 40" fill="none" stroke="var(--brass)" strokeWidth="7" strokeLinecap="round" />
          </svg>
          <span>{t("brand")}</span>
        </a>
        <nav className="topnav">
          {session.status === "signed-in" && (
            <>
              <a href="#/" className="navlink" aria-current={route === "home" ? "page" : undefined}>
                {t("home")}
              </a>
              <a href="#/games" className="navlink" aria-current={route === "games" ? "page" : undefined}>
                {lang === "ru" ? "Игры" : "Games"}
              </a>
              {cashbackCanisterId && (
                <a href="#/cashback" className="navlink" aria-current={route === "cashback" ? "page" : undefined}>
                  {lang === "ru" ? "Кешбэк" : "Cashback"}
                </a>
              )}
              <a href="#/bank" className="navlink" aria-current={route === "bank" ? "page" : undefined}>
                {lang === "ru" ? "Банк времени" : "Time bank"}
              </a>
              {data?.role.is_admin && (
                <a href="#/admin" className="navlink" aria-current={route === "admin" ? "page" : undefined}>
                  {t("admin")}
                </a>
              )}
            </>
          )}
          <button className="btn btn-quiet lang" onClick={() => setLang(lang === "ru" ? "en" : "ru")} aria-label={t("langSwitchLabel")}>
            {t("langSwitch")}
          </button>
          {session.status === "signed-in" && (
            <>
              <button className="principal" onClick={() => copyPrincipal(session.principal)} title={session.principal}>
                <code>{shortPrincipal(session.principal)}</code>
                <span className="principal-hint">{copied ? t("copied") : t("copy")}</span>
              </button>
              <button className="btn btn-quiet" onClick={signOut}>
                {t("signOut")}
              </button>
            </>
          )}
        </nav>
      </header>

      <p className="notice">{t("prototype")}</p>

      {!coreCanisterId ? (
        <main className="center-msg">
          <p>{t("errNoCanister")}</p>
        </main>
      ) : session.status === "loading" ? (
        <main className="center-msg" aria-busy="true">
          <p className="muted">{t("loading")}</p>
        </main>
      ) : session.status === "stuck" ? (
        <main className="center-msg" role="alert">
          <p>{t("sessionStuck")}</p>
          <button className="btn btn-secondary" onClick={() => location.reload()}>
            {t("retry")}
          </button>
        </main>
      ) : session.status === "signed-out" ? (
        <Landing onSignIn={handleSignIn} busy={busy} />
      ) : !data ? (
        <main className="center-msg" aria-busy={!error}>
          {error ? (
            <>
              <p>{t("errGeneric", { message: error })}</p>
              <button className="btn btn-secondary" onClick={refresh}>
                {t("retry")}
              </button>
            </>
          ) : (
            <p className="muted">{t("loading")}</p>
          )}
        </main>
      ) : route === "admin" ? (
        <Admin identity={session.identity} data={data} refresh={refresh} />
      ) : route === "games" ? (
        <Games identity={session.identity} data={data} refresh={refresh} />
      ) : route === "cashback" ? (
        <Cashback identity={session.identity} data={data} />
      ) : route === "bank" ? (
        <Bank identity={session.identity} data={data} refresh={refresh} />
      ) : (
        <Dashboard identity={session.identity} data={data} refresh={refresh} />
      )}

      <footer className="footer">
        <span>{lang === "ru" ? "Работает на Internet Computer. Токен TIME — стандарт ICRC-1." : "Runs on the Internet Computer. TIME is an ICRC-1 token."}</span>
      </footer>
    </div>
  );
}
