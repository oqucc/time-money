import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import type { Identity } from "@icp-sdk/core/agent";
import { authClient, coreActor, devIdentity, ledgerActor } from "./ic";
import type { MeView, OracleView, Role, StatsView, KPoint } from "../bindings/time_core";

// ───────────────────────────── Сессия ─────────────────────────────

export type Session =
  | { status: "loading" }
  /** Вход восстанавливается дольше SESSION_TIMEOUT_MS: показываем, что делать. */
  | { status: "stuck" }
  | { status: "signed-out" }
  | { status: "signed-in"; identity: Identity; principal: string };

/**
 * Библиотека входа ждёт IndexedDB, межвкладочную блокировку и ответ Internet
 * Identity без предела времени: зависнет что-то одно — зависнет весь сайт.
 */
const SESSION_TIMEOUT_MS = 12_000;

export function useSession() {
  const [session, setSession] = useState<Session>({ status: "loading" });
  const [busy, setBusy] = useState(false);

  const sync = useCallback(async () => {
    const dev = await devIdentity();
    if (dev) {
      setSession({ status: "signed-in", identity: dev, principal: dev.getPrincipal().toText() });
      return;
    }
    if (authClient.isAuthenticated()) {
      try {
        const identity = await authClient.getIdentity();
        // Запись о входе есть, а ключа не нашлось: библиотека отдаёт анонима. Это «не вошли».
        if (identity.getPrincipal().isAnonymous()) {
          setSession({ status: "signed-out" });
          return;
        }
        setSession({ status: "signed-in", identity, principal: identity.getPrincipal().toText() });
        return;
      } catch {
        /* сессия есть, но учётных данных у этого origin нет — считаем, что не вошли */
      }
    }
    setSession({ status: "signed-out" });
  }, []);

  useEffect(() => {
    void sync();
    return authClient.subscribe(() => void sync());
  }, [sync]);

  // Поздний ответ всё равно побеждает: sync() заменит "stuck" настоящим состоянием.
  useEffect(() => {
    if (session.status !== "loading") return;
    const timer = setTimeout(() => setSession((s) => (s.status === "loading" ? { status: "stuck" } : s)), SESSION_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [session.status]);

  const signIn = useCallback(async () => {
    setBusy(true);
    try {
      await authClient.signIn();
      await sync();
    } finally {
      setBusy(false);
    }
  }, [sync]);

  const signOut = useCallback(async () => {
    await authClient.signOut();
    setSession({ status: "signed-out" });
  }, []);

  return { session, signIn, signOut, busy };
}

// ───────────────────────────── Данные приложения ─────────────────────────────

export type AppData = {
  me: MeView;
  stats: StatsView;
  oracle: OracleView;
  role: Role;
  kHistory: KPoint[];
  balance: bigint | null;
  /** Date.now() в момент, когда пришёл ответ get_me (для живого счётчика). */
  fetchedAtMs: number;
};

export function useAppData(identity: Identity | null) {
  const [data, setData] = useState<AppData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reqId = useRef(0);

  const refresh = useCallback(async () => {
    const id = ++reqId.current;
    try {
      const core = coreActor(identity ?? undefined);
      const ledger = ledgerActor(identity ?? undefined);
      const principal = identity?.getPrincipal();
      const [me, stats, oracle, role, kHistory] = await Promise.all([
        core.get_me(),
        core.get_stats(),
        core.get_oracle(),
        core.my_role(),
        core.get_k_history(60),
      ]);
      const fetchedAtMs = Date.now();
      let balance: bigint | null = null;
      if (ledger && principal && !principal.isAnonymous()) {
        balance = await ledger.icrc1_balance_of({ owner: principal, subaccount: undefined }).catch(() => null);
      }
      if (id === reqId.current) {
        setData({ me, stats, oracle, role, kHistory, balance, fetchedAtMs });
        setError(null);
      }
    } catch (e) {
      if (id === reqId.current) setError(e instanceof Error ? e.message : String(e));
    }
  }, [identity]);

  useEffect(() => {
    setData(null);
    void refresh();
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void refresh();
    }, 15_000);
    const onVisible = () => document.visibilityState === "visible" && void refresh();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [refresh]);

  return { data, error, refresh };
}

// ───────────────────────────── Уведомления ─────────────────────────────

type Toast = { id: number; kind: "ok" | "error"; text: string };
const ToastCtx = createContext<(kind: Toast["kind"], text: string) => void>(() => {});

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const push = useCallback((kind: Toast["kind"], text: string) => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t.slice(-2), { id, kind, text }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), kind === "error" ? 9_000 : 4_500);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="toasts" role="status" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`toast toast-${t.kind}`}>
            {t.text}
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}

export const useToast = () => useContext(ToastCtx);

export function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(
    () => typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches,
  );
  useEffect(() => {
    const mq = matchMedia("(prefers-reduced-motion: reduce)");
    const on = () => setReduced(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return reduced;
}
