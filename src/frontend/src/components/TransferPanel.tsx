import { useState, type FormEvent } from "react";
import type { Identity } from "@icp-sdk/core/agent";
import { Principal } from "@icp-sdk/core/principal";
import { coreCanisterId, gameCanisterId, ledgerActor, ledgerCanisterId } from "../lib/ic";
import { useToast } from "../lib/hooks";
import { parseScaled, shortPrincipal, timeString, tokens } from "../lib/format";

/** Комиссия леджера TIME за перевод, e8s (параметр леджера при установке). */
const LEDGER_FEE = 10_000n;

type Lang = "ru" | "en";

/** Точная десятичная запись суммы e8s (без ошибок округления float). */
const exact = (e8s: bigint) => {
  const frac = (e8s % 100_000_000n).toString().padStart(8, "0").replace(/0+$/, "");
  return `${e8s / 100_000_000n}${frac ? `.${frac}` : ""}`;
};

/** Куда переводить нельзя: деньги пропадут или сгорят. */
function systemAccountReason(p: Principal, L: (ru: string, en: string) => string): string | null {
  const id = p.toText();
  if (id === coreCanisterId) {
    return L(
      "Это ядро системы: перевод на его основной счёт сжигает токены. Отправлять нельзя.",
      "This is the system core: a transfer to its main account burns tokens. Not allowed.",
    );
  }
  if (id === gameCanisterId) {
    return L(
      "Это канистра игры. Чтобы играть, пополняйте игровой баланс в разделе «Игры» — прямой перевод не зачислится.",
      "This is the game canister. Top up your game balance under Games — a direct transfer is not credited.",
    );
  }
  if (id === ledgerCanisterId || p.isAnonymous()) {
    return L("Это служебный адрес, перевод на него пропадёт.", "This is a system address; a transfer there is lost.");
  }
  return null;
}

/**
 * Перевод TIME другому человеку. Пользователь подписывает перевод сам
 * (icrc1_transfer в леджере); канистры проекта в переводе не участвуют.
 */
export function TransferPanel({
  identity,
  balance,
  lang,
  onDone,
}: {
  identity: Identity;
  balance: bigint | null;
  lang: Lang;
  onDone: () => Promise<void>;
}) {
  const L = (ru: string, en: string) => (lang === "ru" ? ru : en);
  const toast = useToast();
  const me = identity.getPrincipal();
  const [to, setTo] = useState("");
  const [amount, setAmount] = useState("");
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);

  let recipient: Principal | null = null;
  try {
    recipient = to.trim() ? Principal.fromText(to.trim()) : null;
  } catch {
    recipient = null;
  }
  const e8s = parseScaled(amount, 8);
  const blocked = recipient ? systemAccountReason(recipient, L) : null;
  const self = recipient !== null && recipient.toText() === me.toText();
  const total = e8s !== null ? e8s + LEDGER_FEE : null;
  const enough = balance !== null && total !== null && total <= balance;
  const max = balance !== null && balance > LEDGER_FEE ? balance - LEDGER_FEE : 0n;

  const problem =
    to.trim() && !recipient
      ? L("Адрес не похож на principal: проверьте, что скопирован целиком", "That is not a valid principal: check it was copied in full")
      : blocked ?? (self ? L("Это ваш собственный адрес", "This is your own address") : null) ??
        (amount.trim() && e8s === null ? L("Сумма: число, до 8 знаков после запятой", "Amount: a number with up to 8 decimals") : null) ??
        (e8s !== null && !enough ? L("Не хватает TIME с учётом комиссии", "Not enough TIME including the fee") : null);
  const ready = recipient !== null && e8s !== null && e8s > 0n && !problem;

  const send = async () => {
    if (!recipient || e8s === null) return;
    const ledger = ledgerActor(identity);
    if (!ledger) return;
    setBusy(true);
    try {
      const res = await ledger.icrc1_transfer({
        to: { owner: recipient },
        amount: e8s,
        fee: LEDGER_FEE,
        // Метка времени: повторная отправка того же перевода (двойное нажатие,
        // повтор после обрыва связи) леджер отклонит как дубликат.
        created_at_time: BigInt(Date.now()) * 1_000_000n,
      });
      if (res.__kind__ === "Err") {
        const k = res.Err.__kind__;
        throw new Error(
          k === "InsufficientFunds"
            ? L("Не хватает TIME с учётом комиссии", "Not enough TIME including the fee")
            : k === "Duplicate"
              ? L("Такой перевод уже отправлен", "This transfer was already sent")
              : L(`Леджер отклонил перевод: ${k}`, `The ledger rejected the transfer: ${k}`),
        );
      }
      toast(
        "ok",
        L(
          `Отправлено ${tokens(e8s, lang)} TIME на ${shortPrincipal(recipient.toText())} (блок ${res.Ok})`,
          `Sent ${tokens(e8s, lang)} TIME to ${shortPrincipal(recipient.toText())} (block ${res.Ok})`,
        ),
      );
      setTo("");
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

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (ready) setConfirm(true);
  };

  return (
    <section className="transfer-panel" aria-labelledby="transfer-title">
      <h2 id="transfer-title" className="section-title">
        {L("Перевод времени", "Send time")}
      </h2>

      <div className="my-address">
        <span className="muted">{L("Ваш адрес для получения TIME", "Your address for receiving TIME")}</span>
        <button
          type="button"
          className="address-copy"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(me.toText());
              setCopied(true);
              setTimeout(() => setCopied(false), 1500);
            } catch {
              /* буфер обмена недоступен — адрес можно выделить вручную */
            }
          }}
        >
          <code>{me.toText()}</code>
          <small>{copied ? L("скопировано", "copied") : L("нажмите, чтобы скопировать", "tap to copy")}</small>
        </button>
      </div>

      {confirm && recipient && e8s !== null ? (
        <div className="transfer-confirm" role="alertdialog" aria-labelledby="tc-title">
          <p id="tc-title" className="transfer-confirm-title">
            {L("Отправить", "Send")} <b>{tokens(e8s, lang)} TIME</b> {L("на адрес", "to")}
          </p>
          <code className="transfer-confirm-to">{recipient.toText()}</code>
          <p className="muted">
            {L("Комиссия леджера", "Ledger fee")} {tokens(LEDGER_FEE, lang)} TIME · {L("спишется", "total")} {tokens(e8s + LEDGER_FEE, lang)} TIME.{" "}
            {L("Перевод нельзя отменить — проверьте адрес.", "Transfers cannot be undone — check the address.")}
          </p>
          <div className="transfer-actions">
            <button className="btn btn-quiet" onClick={() => setConfirm(false)} disabled={busy}>
              {L("Изменить", "Edit")}
            </button>
            <button className="btn btn-primary" onClick={send} disabled={busy}>
              {busy ? L("Отправляю…", "Sending…") : L("Подтвердить перевод", "Confirm transfer")}
            </button>
          </div>
        </div>
      ) : (
        <form className="transfer-form" onSubmit={submit} noValidate>
          <label className="field">
            <span>{L("Адрес получателя", "Recipient address")}</span>
            <input
              value={to}
              onChange={(e) => setTo(e.target.value)}
              placeholder="aaaaa-bbbbb-ccccc-…"
              autoComplete="off"
              spellCheck={false}
              aria-invalid={!!to.trim() && (!recipient || !!blocked || self)}
            />
            <small>
              {L(
                "Получатель копирует его в своём кабинете на этом сайте, или даёт адрес кошелька ICP (например, OISY).",
                "The recipient copies it from their dashboard on this site, or gives an ICP wallet address (e.g. OISY).",
              )}
            </small>
          </label>
          <label className="field">
            <span>{L("Сумма, TIME", "Amount, TIME")}</span>
            <span className="amount-row">
              <input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="1" aria-invalid={!!amount.trim() && (e8s === null || !enough)} />
              <button type="button" className="btn btn-quiet btn-sm" disabled={max === 0n} onClick={() => setAmount(exact(max))}>
                {L("Всё", "Max")}
              </button>
            </span>
            <small>
              {L("В кошельке", "In wallet")} {balance === null ? "—" : `${timeString(balance, lang, 4)} TIME`} · {L("комиссия", "fee")} {tokens(LEDGER_FEE, lang)} TIME
            </small>
          </label>
          {problem && (
            <p className="transfer-problem" role="alert">
              {problem}
            </p>
          )}
          <button className="btn btn-primary" disabled={!ready}>
            {L("Продолжить", "Continue")}
          </button>
        </form>
      )}
    </section>
  );
}
