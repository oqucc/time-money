import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import type { Identity } from "@icp-sdk/core/agent";
import { Principal } from "@icp-sdk/core/principal";
import type { HandRecord, LobbyView, RowArg, TableView } from "../bindings/game_pineapple";
import { gameActor, gameCanisterId, ledgerActor, unwrap } from "../lib/ic";
import type { AppData } from "../lib/hooks";
import { useToast } from "../lib/hooks";
import { useI18n } from "../lib/i18n";
import { dateTime, parseScaled, timeString, tokens } from "../lib/format";
import { PineappleTable, HandResult } from "../components/PineappleTable";
import { LEVEL_NAME, PracticeTable } from "../components/PracticeTable";
import { FifthPractice } from "../components/fifth/FifthPractice";
import { Fifth2Practice } from "../components/fifth2/Fifth2Practice";
import { HoneyPractice } from "../components/honey/HoneyPractice";
import { TileIcon } from "../components/honey/HoneyIcon";
import { FifthGallery } from "../components/fifth/FifthGallery";
import { ElementIcon } from "../components/fifth/ElementIcon";
import type { Level } from "../lib/ofcBot";

type Props = { identity: Identity; data: AppData; refresh: () => Promise<void> };

/** Лобби и стол «Ананаса»: баланс, ставки, очередь, закрытые столы, игра. */
export function Games({ identity, data, refresh }: Props) {
  const { lang } = useI18n();
  const L = (ru: string, en: string) => (lang === "ru" ? ru : en);
  const toast = useToast();
  const game = gameActor(identity);
  const [lobby, setLobby] = useState<LobbyView | null>(null);
  const [table, setTable] = useState<TableView | null>(null);
  const [offsetMs, setOffsetMs] = useState(0);
  const [busy, setBusy] = useState<string | null>(null);
  const [history, setHistory] = useState<HandRecord[]>([]);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [practice, setPractice] = useState<Level | null>(null);
  const [fifth, setFifth] = useState<false | "v1" | "v2">(false);
  const [honey, setHoney] = useState(false);

  const load = useCallback(async () => {
    if (!game) return;
    const [l, t] = await Promise.all([game.get_lobby(), game.get_my_table()]);
    setLobby(l);
    setTable(t);
    if (t) setOffsetMs(Number(t.server_time_ns / 1_000_000n) - Date.now());
  }, [game]);

  // Опрос: за столом — чаще, в лобби — реже.
  useEffect(() => {
    let stop = false;
    const loop = async () => {
      try {
        await load();
      } catch {
        /* сеть моргнула — следующий опрос */
      }
      if (!stop) timer.current = setTimeout(loop, table ? 1200 : 5000);
    };
    void loop();
    return () => {
      stop = true;
      if (timer.current) clearTimeout(timer.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [load, table === null]);

  useEffect(() => {
    if (!game || table) return;
    game.get_my_hands(0n, 10n).then(setHistory).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [table === null, identity]);

  const run = async (key: string, fn: () => Promise<string | void>) => {
    setBusy(key);
    try {
      const msg = await fn();
      if (msg) toast("ok", msg);
      await load();
      await refresh();
    } catch (e) {
      toast("error", e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  if (honey) {
    return (
      <main className="games">
        <HoneyPractice onExit={() => setHoney(false)} />
      </main>
    );
  }
  if (fifth) {
    return (
      <main className="games">
        {fifth === "v2" ? <Fifth2Practice onExit={() => setFifth(false)} /> : <FifthPractice onExit={() => setFifth(false)} />}
      </main>
    );
  }
  if (practice) {
    return (
      <main className="games">
        <PracticeTable level={practice} lang={lang} onExit={() => setPractice(null)} />
      </main>
    );
  }
  if (!gameCanisterId || !game) {
    return (
      <main className="games">
        <p className="muted">{L("Игра на ставки ещё не развёрнута в этой сети.", "Staked play is not deployed on this network yet.")}</p>
        <PracticeBlock lang={lang} onStart={setPractice} />
        <FifthBlock onStart={setFifth} />
        <HoneyBlock onStart={() => setHoney(true)} />
      </main>
    );
  }
  if (!lobby) {
    return (
      <main className="center-msg" aria-busy="true">
        <p className="muted">{L("Загружаю…", "Loading…")}</p>
      </main>
    );
  }

  const s = lobby.settings;

  if (table && table.status === "Playing") {
    return (
      <main className="games">
        <PineappleTable
          table={table}
          lang={lang}
          offsetMs={offsetMs}
          busy={busy !== null}
          moveSecs={Number(s.move_secs)}
          fantasySecs={Number(s.fantasy_move_secs)}
          bankSecs={Number(s.time_bank_secs)}
          onPlay={(placements: { card: number; row: RowArg }[], discards: number[]) =>
            run("play", async () => {
              unwrap(await game.play(placements, Uint8Array.from(discards)));
            })
          }
          onLeave={() =>
            run("leave", async () => {
              unwrap(await game.leave_table());
              return L("Встанете из-за стола после раздачи", "You will leave after this hand");
            })
          }
        />
      </main>
    );
  }

  const verified = data.me.verified;
  return (
    <main className="games">
      <h1 className="page-title">{L("Игры", "Games")}</h1>
      <p className="lead">
        {L(
          "«Ананас» — открытый китайский покер на двоих. Ставки в TIME, раздача — из случайности сети ICP, которую можно проверить после каждой руки. Плата — только за работу канистры и уходит в банк времени.",
          "Pineapple is open-face Chinese poker for two. Stakes in TIME; cards come from the ICP network's randomness, verifiable after every hand. The only fee covers the canister's work and goes to the time bank.",
        )}
      </p>

      {!verified && (
        <p className="games-gate" role="note">
          {L(
            "Играть могут только подтверждённые люди — так за столом нет ботов и второго аккаунта соперника. Подтвердите себя в кабинете.",
            "Only verified people can play, so there are no bots or second accounts at the table. Verify yourself on the dashboard.",
          )}
        </p>
      )}

      {table && table.status === "Waiting" && (
        <WaitingPanel table={table} busy={busy !== null} lang={lang} onCancel={() => run("leave", async () => {
          unwrap(await game.leave_table());
          return L("Стол закрыт, бай-ин вернулся на баланс", "Table closed, buy-in returned to balance");
        })} />
      )}

      <div className="games-grid">
        <Wallet identity={identity} data={data} lobby={lobby} busy={busy} run={run} lang={lang} />

        <section className="admin-block" aria-labelledby="g-stakes">
          <h2 id="g-stakes" className="section-title">
            {L("Сесть за стол", "Take a seat")}
          </h2>
          <ul className="stakes">
            {[...s.stakes_e8s].map((stake) => {
              const buyin = stake * s.buyin_points;
              const waiting = lobby.waiting.some(([st]) => st === stake);
              const enough = lobby.balance_e8s >= buyin;
              return (
                <li key={stake.toString()} className="stake">
                  <span className="stake-point">
                    {tokens(stake, lang)} <small>TIME {L("за очко", "per point")}</small>
                  </span>
                  <span className="muted">
                    {L("Бай-ин", "Buy-in")} {tokens(buyin, lang)} TIME
                    {waiting && <b className="stake-waiting"> · {L("соперник ждёт", "opponent waiting")}</b>}
                  </span>
                  <span className="stake-actions">
                    <button
                      className="btn btn-primary btn-sm"
                      disabled={busy !== null || !verified || !enough || !!table}
                      onClick={() => run(`q${stake}`, async () => void unwrap(await game.join_queue(stake)))}
                    >
                      {busy === `q${stake}` ? L("Сажусь…", "Joining…") : L("Найти соперника", "Find opponent")}
                    </button>
                    <button
                      className="btn btn-secondary btn-sm"
                      disabled={busy !== null || !verified || !enough || !!table}
                      onClick={() => run(`p${stake}`, async () => void unwrap(await game.create_private(stake)))}
                    >
                      {L("Пригласить друга", "Invite a friend")}
                    </button>
                  </span>
                  {!enough && <small className="muted">{L("Пополните игровой баланс", "Top up your game balance")}</small>}
                </li>
              );
            })}
          </ul>
          <JoinByCode busy={busy !== null || !verified || !!table} lang={lang} onJoin={(code) => run("code", async () => void unwrap(await game.join_private(code)))} />
        </section>
      </div>

      <PracticeBlock lang={lang} onStart={setPractice} disabled={!!table} />
      <FifthBlock onStart={setFifth} disabled={!!table} />
      <HoneyBlock onStart={() => setHoney(true)} disabled={!!table} />

      <Rules lang={lang} fee={s.fee_per_player_e8s} moveSecs={Number(s.move_secs)} bankSecs={Number(s.time_bank_secs)} buyin={s.buyin_points} />

      {history.length > 0 && (
        <section className="admin-block" aria-labelledby="g-history">
          <h2 id="g-history" className="section-title">
            {L("Мои раздачи", "My hands")}
          </h2>
          {history.slice(0, 1).map((h) => (
            <HandResult key={h.id.toString()} rec={h} mySeat={h.players.findIndex((p) => p.toText() === identity.getPrincipal().toText())} lang={lang} offsetMs={offsetMs} />
          ))}
          <table className="table">
            <thead>
              <tr>
                <th scope="col">#</th>
                <th scope="col">{L("Когда", "When")}</th>
                <th scope="col" className="num">{L("Очки", "Points")}</th>
                <th scope="col" className="num">TIME</th>
              </tr>
            </thead>
            <tbody>
              {history.map((h) => {
                const sign = h.players[0].toText() === identity.getPrincipal().toText() ? 1 : -1;
                const tr = h.transfer_e8s * BigInt(sign);
                return (
                  <tr key={h.id.toString()}>
                    <td>{h.id.toString()}</td>
                    <td>{dateTime(h.finished_at, lang)}</td>
                    <td className="num">{h.points * sign}</td>
                    <td className="num">
                      {tr > 0n ? "+" : tr < 0n ? "−" : ""}
                      {tokens(tr < 0n ? -tr : tr, lang)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </section>
      )}
    </main>
  );
}

function Wallet({
  identity,
  data,
  lobby,
  busy,
  run,
  lang,
}: {
  identity: Identity;
  data: AppData;
  lobby: LobbyView;
  busy: string | null;
  run: (key: string, fn: () => Promise<string | void>) => Promise<void>;
  lang: "ru" | "en";
}) {
  const L = (ru: string, en: string) => (lang === "ru" ? ru : en);
  const [dep, setDep] = useState("");
  const [wd, setWd] = useState("");
  const fee = lobby.settings.ledger_fee_e8s;
  const depE8s = parseScaled(dep, 8);
  const wdE8s = parseScaled(wd, 8);

  const deposit = (e: FormEvent) => {
    e.preventDefault();
    if (!depE8s) return;
    void run("dep", async () => {
      const ledger = ledgerActor(identity);
      const game = gameActor(identity);
      if (!ledger || !game || !gameCanisterId) throw new Error("Нет связи с леджером");
      // Разрешить игре списать сумму + комиссию леджера, затем пополнить.
      const approve = await ledger.icrc2_approve({
        spender: { owner: Principal.fromText(gameCanisterId) },
        amount: depE8s + fee,
      });
      if (approve.__kind__ === "Err") {
        throw new Error(
          approve.Err.__kind__ === "InsufficientFunds"
            ? L("В кошельке недостаточно TIME (с учётом комиссий)", "Not enough TIME in the wallet (including fees)")
            : L(`Кошелёк не разрешил списание: ${approve.Err.__kind__}`, `The wallet refused the approval: ${approve.Err.__kind__}`),
        );
      }
      unwrap(await game.deposit(depE8s));
      setDep("");
      return L("Игровой баланс пополнен", "Game balance topped up");
    });
  };
  const withdraw = (e: FormEvent) => {
    e.preventDefault();
    if (!wdE8s) return;
    void run("wd", async () => {
      const game = gameActor(identity);
      if (!game) throw new Error("—");
      unwrap(await game.withdraw(wdE8s));
      setWd("");
      return L("Отправлено в кошелёк", "Sent to your wallet");
    });
  };
  return (
    <section className="admin-block" aria-labelledby="g-wallet">
      <h2 id="g-wallet" className="section-title">
        {L("Игровой баланс", "Game balance")}
      </h2>
      <p className="wallet-big">
        {timeString(lobby.balance_e8s, lang, 4)} <small>TIME</small>
      </p>
      <p className="muted">
        {L("В кошельке", "In wallet")}: {data.balance !== null ? `${timeString(data.balance, lang, 4)} TIME` : "—"}
      </p>
      <form className="inline-form" onSubmit={deposit}>
        <label className="field">
          <span>{L("Пополнить с кошелька", "Top up from wallet")}</span>
          <input inputMode="decimal" placeholder="5" value={dep} onChange={(e) => setDep(e.target.value)} aria-invalid={dep !== "" && !depE8s} />
          <small>
            {L("Леджер берёт две комиссии: за разрешение и за списание —", "The ledger charges two fees, for the approval and the transfer:")}{" "}
            {timeString(2n * fee, lang, 4)} TIME
          </small>
        </label>
        <button className="btn btn-primary" disabled={busy !== null || !depE8s}>
          {busy === "dep" ? L("Пополняю…", "Topping up…") : L("Пополнить", "Top up")}
        </button>
      </form>
      <form className="inline-form" onSubmit={withdraw}>
        <label className="field">
          <span>{L("Вывести в кошелёк", "Withdraw to wallet")}</span>
          <input inputMode="decimal" placeholder="1" value={wd} onChange={(e) => setWd(e.target.value)} aria-invalid={wd !== "" && !wdE8s} />
          <small>
            {L("Придёт сумма минус комиссия леджера", "You receive the amount minus the ledger fee")} {timeString(fee, lang, 4)} TIME
          </small>
        </label>
        <button className="btn btn-secondary" disabled={busy !== null || !wdE8s}>
          {busy === "wd" ? L("Вывожу…", "Withdrawing…") : L("Вывести", "Withdraw")}
        </button>
      </form>
    </section>
  );
}

function WaitingPanel({ table, busy, lang, onCancel }: { table: TableView; busy: boolean; lang: "ru" | "en"; onCancel: () => void }) {
  const L = (ru: string, en: string) => (lang === "ru" ? ru : en);
  const [copied, setCopied] = useState(false);
  return (
    <section className="waiting" aria-live="polite">
      {table.private_code ? (
        <>
          <p className="waiting-title">{L("Закрытый стол создан. Отправьте другу код:", "Private table created. Send your friend the code:")}</p>
          <button
            className="invite-code"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(table.private_code ?? "");
                setCopied(true);
                setTimeout(() => setCopied(false), 1500);
              } catch {
                /* буфер обмена недоступен */
              }
            }}
          >
            {table.private_code}
            <small>{copied ? L("скопировано", "copied") : L("нажмите, чтобы скопировать", "tap to copy")}</small>
          </button>
          <p className="muted">{L("Друг вводит его в поле «Войти по коду» в разделе «Игры».", "Your friend enters it under “Join by code” in Games.")}</p>
        </>
      ) : (
        <p className="waiting-title">
          {L("Ищем соперника за столом", "Looking for an opponent at")} {tokens(table.stake_e8s, lang)} TIME {L("за очко…", "per point…")}
        </p>
      )}
      <button className="btn btn-quiet" onClick={onCancel} disabled={busy}>
        {L("Отменить", "Cancel")}
      </button>
    </section>
  );
}

function JoinByCode({ busy, lang, onJoin }: { busy: boolean; lang: "ru" | "en"; onJoin: (code: string) => void }) {
  const L = (ru: string, en: string) => (lang === "ru" ? ru : en);
  const [code, setCode] = useState("");
  return (
    <form
      className="inline-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (code.trim().length >= 6) onJoin(code.trim());
      }}
    >
      <label className="field">
        <span>{L("Войти по коду от друга", "Join by a friend's code")}</span>
        <input value={code} maxLength={8} placeholder="ABC123" autoCapitalize="characters" onChange={(e) => setCode(e.target.value.toUpperCase())} />
      </label>
      <button className="btn btn-secondary" disabled={busy || code.trim().length < 6}>
        {L("Войти", "Join")}
      </button>
    </form>
  );
}

function Rules({ lang, fee, moveSecs, bankSecs, buyin }: { lang: "ru" | "en"; fee: bigint; moveSecs: number; bankSecs: number; buyin: bigint }) {
  const ru = lang === "ru";
  return (
    <details className="rules">
      <summary>{ru ? "Правила и честность" : "Rules and fairness"}</summary>
      {ru ? (
        <div>
          <p>Каждый собирает 13 карт в три ряда: верх — 3 карты, середина — 5, низ — 5. Карты кладутся в открытую и не перекладываются. Сначала 5 карт, затем четыре раза по 3: две в ряды, одну в закрытый сброс.</p>
          <p>Низ должен быть не слабее середины, середина — не слабее верха, иначе фол: рука проигрывает все ряды. По очку за каждый выигранный ряд, +3 за все три, плюс бонусы за сильные комбинации. Пара дам и выше наверху — фэнтезиленд: в следующей раздаче 14 карт сразу.</p>
          <p>На ход {moveSecs} с плюс запас {bankSecs} с на раздачу; не успели — карты кладутся автоматически снизу вверх. Бай-ин {buyin.toString()} очков; за раздачу нельзя проиграть больше, чем лежит на столе.</p>
          <p>Карты не тасуются заранее: каждая сдача берёт свежую случайность сети ICP, которую никто не знает наперёд. После раздачи кнопка «Проверить раздачу» пересчитывает все карты в вашем браузере. Плата — {fee === 0n ? "0" : (Number(fee) / 1e8).toString()} TIME с игрока за раздачу, только на работу канистры; она уходит в банк времени, в «Операционные расходы».</p>
        </div>
      ) : (
        <div>
          <p>Each player builds 13 cards into three rows: top 3, middle 5, bottom 5. Cards are face up and never move. First 5 cards, then four rounds of 3: two to rows, one to a hidden discard.</p>
          <p>Bottom must be at least as strong as middle and middle at least as strong as top, or the hand fouls and loses every row. One point per row won, +3 for all three, plus bonuses for strong hands. Queens or better on top earns Fantasyland: 14 cards at once next hand.</p>
          <p>{moveSecs} s per move plus a {bankSecs} s bank per hand; time out and the cards are placed bottom-up automatically. Buy-in is {buyin.toString()} points; you can never lose more than is on the table in one hand.</p>
          <p>Cards are not shuffled in advance: every deal takes fresh ICP network randomness nobody knows beforehand. After each hand, “Verify the deal” recomputes every card in your browser. The only fee is {(Number(fee) / 1e8).toString()} TIME per player per hand for the canister's work; it goes to the time bank's operating expenses.</p>
        </div>
      )}
    </details>
  );
}

/** Тренировка с ИИ: бесплатно, без ставок, доступна всем, бот работает в браузере. */
function PracticeBlock({ lang, onStart, disabled }: { lang: "ru" | "en"; onStart: (l: Level) => void; disabled?: boolean }) {
  const L = (ru: string, en: string) => (lang === "ru" ? ru : en);
  const levels: Level[] = ["easy", "medium", "hard"];
  const about: Record<Level, [string, string]> = {
    easy: ["Ходит по первому впечатлению и ошибается", "Plays on first impressions and makes mistakes"],
    medium: ["Прикидывает сотни вариантов доигрывания", "Weighs hundreds of possible run-outs"],
    hard: ["Перебирает тысячи вариантов, думает дольше", "Weighs thousands of run-outs, thinks longer"],
  };
  return (
    <section className="admin-block practice" aria-labelledby="g-practice">
      <h2 id="g-practice" className="section-title">
        {L("Тренировка с ИИ", "Practice vs AI")}
      </h2>
      <p className="muted">
        {L(
          "Бесплатно и без ставок. ИИ работает прямо в вашем браузере и видит только то, что видел бы человек: свои карты и открытую раскладку соперника. Победы над ИИ не идут в рейтинг и не дают наград.",
          "Free, no stakes. The AI runs in your browser and sees only what a person would: its own cards and the opponent's open board. Wins against the AI are not rated and earn no rewards.",
        )}
      </p>
      <ul className="practice-levels">
        {levels.map((lv) => (
          <li key={lv}>
            <button className="btn btn-secondary practice-level" disabled={disabled} onClick={() => onStart(lv)}>
              <b>{LEVEL_NAME[lv][lang === "ru" ? 0 : 1]}</b>
              <small>{about[lv][lang === "ru" ? 0 : 1]}</small>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** «5-й элемент»: карточная дуэль стихий, пока — тренировка с ИИ. */
function FifthBlock({ onStart, disabled }: { onStart: (v: "v1" | "v2") => void; disabled?: boolean }) {
  const [cards, setCards] = useState(false);
  return (
    <section className="admin-block" aria-labelledby="g-fifth">
      <h2 id="g-fifth" className="section-title">
        5-й элемент <span className="badge">v2 · прототип · тренировка</span>
      </h2>
      <p className="muted">
        Дуэль башен четырёх стихий. Новая версия: колода растёт прямо в бою — покупайте карты на общем рынке стихий; удар по следу другой стихии вызывает
        реакцию; Время показывает следующее событие заранее, а действие можно занять у следующего хода. Пока — только против ИИ, без ставок.
      </p>
      <p className="fifth-elements" aria-hidden="true">
        {([0, 1, 2, 3, 4] as const).map((e) => (
          <span key={e} className={`el-${e}`}>
            <ElementIcon el={e} size={22} />
          </span>
        ))}
      </p>
      <p className="fifth-block-actions">
        <button className="btn btn-primary" onClick={() => onStart("v2")} disabled={disabled}>
          Играть — новая версия
        </button>
        <button className="btn btn-quiet" onClick={() => onStart("v1")} disabled={disabled}>
          Классическая (v1)
        </button>
        <button className="btn btn-quiet" aria-expanded={cards} onClick={() => setCards((v) => !v)}>
          {cards ? "Скрыть карты v1" : "Карты и события v1"}
        </button>
      </p>
      {cards && <FifthGallery />}
    </section>
  );
}

/** «Медовый бой»: дуэль «три в ряд» на одном поле, пока — тренировка с ИИ. */
function HoneyBlock({ onStart, disabled }: { onStart: () => void; disabled?: boolean }) {
  return (
    <section className="admin-block" aria-labelledby="g-honey">
      <h2 id="g-honey" className="section-title">
        Медовый бой <span className="badge">новая игра · тренировка</span>
      </h2>
      <p className="muted">
        Дуэль «три в ряд» на одном поле 7×7: ходите по очереди, мёд и шишки бьют, соты держат щит, цветы лечат, пчёлы собирают рой. Следующие фишки видны
        заранее — думайте, что оставите сопернику. Партия — несколько минут. Пока — только против ИИ, без ставок.
      </p>
      <p className="fifth-elements" aria-hidden="true">
        {[0, 1, 2, 3, 4].map((t) => (
          <TileIcon key={t} t={t} size={26} />
        ))}
      </p>
      <p className="fifth-block-actions">
        <button className="btn btn-primary" onClick={onStart} disabled={disabled}>
          Играть с ИИ
        </button>
      </p>
    </section>
  );
}
