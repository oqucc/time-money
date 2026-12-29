import { AuthClient } from "@icp-sdk/auth/client";
import type { Identity } from "@icp-sdk/core/agent";
import { ResilientCredentialStorage } from "./credentialStorage";
import { safeGetCanisterEnv } from "@icp-sdk/core/agent/canister-env";
import { createActor as createCore, type Time_core } from "../bindings/time_core";
import { createActor as createLedger, type Icrc1_ledger } from "../bindings/icrc1_ledger";
import { createActor as createGame, type Game_pineapple } from "../bindings/game_pineapple";
import { createActor as createCashback, type Cashback } from "../bindings/cashback";

// Cookie `ic_env` ставит канистра фронтенда (или dev-сервер Vite): ID канистр и
// корневой ключ сети. Корневой ключ НИКОГДА не запрашивается у сети в рантайме.
const env = safeGetCanisterEnv();
const rootKey = env?.IC_ROOT_KEY;

export const coreCanisterId: string | undefined = env?.["PUBLIC_CANISTER_ID:time_core"];
export const ledgerCanisterId: string | undefined = env?.["PUBLIC_CANISTER_ID:ledger"];
export const gameCanisterId: string | undefined = env?.["PUBLIC_CANISTER_ID:game_pineapple"];
export const cashbackCanisterId: string | undefined = env?.["PUBLIC_CANISTER_ID:cashback"];

// Internet Identity в основной сети (id.ai). Работает и с локальной сетью icp-cli.
// Хранилище и запросы — с пределом ожидания: иначе одно зависание держит вход вечно.
const AUTH_FETCH_TIMEOUT_MS = 30_000;
export const credentialStorage = new ResilientCredentialStorage();
export const authClient = new AuthClient({
  credentialStorage,
  agentOptions: {
    fetch: (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(AUTH_FETCH_TIMEOUT_MS) }),
  },
});

export function coreActor(identity?: Identity): Time_core {
  if (!coreCanisterId) throw new Error("Не найден ID канистры time_core");
  return createCore(coreCanisterId, { agentOptions: { identity, rootKey } });
}

export function ledgerActor(identity?: Identity): Icrc1_ledger | null {
  if (!ledgerCanisterId) return null;
  return createLedger(ledgerCanisterId, { agentOptions: { identity, rootKey } });
}

export function gameActor(identity?: Identity): Game_pineapple | null {
  if (!gameCanisterId) return null;
  return createGame(gameCanisterId, { agentOptions: { identity, rootKey } });
}

/** Реестр кешбэка («Активность = ценность»). Пока канистры нет на сайте — `null`. */
export function cashbackActor(identity?: Identity): Cashback | null {
  if (!cashbackCanisterId) return null;
  return createCashback(cashbackCanisterId, { agentOptions: { identity, rootKey } });
}

/**
 * Только для локальной разработки и визуальных проверок: `?dev=<seed>` входит
 * детерминированным ключом без Internet Identity. В продакшен-сборку этот код не
 * попадает (ветка `import.meta.env.DEV` вырезается сборщиком).
 */
export async function devIdentity(): Promise<Identity | null> {
  if (!import.meta.env.DEV) return null;
  const seed = new URLSearchParams(location.search).get("dev");
  if (!seed) return null;
  const { Ed25519KeyIdentity } = await import("@icp-sdk/core/identity");
  const bytes = new Uint8Array(32);
  new TextEncoder().encode(seed).forEach((b, i) => (bytes[i % 32] ^= b));
  return Ed25519KeyIdentity.generate(bytes);
}

/** Развернуть Candid `Result` в значение или исключение с текстом ошибки канистры. */
export function unwrap<T>(r: { __kind__: "Ok"; Ok: T } | { __kind__: "Err"; Err: string }): T {
  if (r.__kind__ === "Err") throw new Error(r.Err);
  return r.Ok;
}
