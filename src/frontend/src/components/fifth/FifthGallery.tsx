import { useState } from "react";
import { CARDS, EL_GEN, EL_NAME, EVENTS, type El } from "../../lib/fifth/cards";
import { DEFAULT_PARAMS } from "../../lib/fifth/engine";
import { ElementIcon } from "./ElementIcon";
import { FifthCard } from "./FifthCard";

const ABOUT: Record<El, string> = {
  0: "Урон, сжигание запасов и источников соперника. Часть карт ранит и своего хозяина.",
  1: "Рост башни, кража эссенций, лишение соперника дохода.",
  2: "Темп: «Ещё ход», прямой урон молнией в обход стены, катализ огня и воды.",
  3: "Стена, источники, тяжёлые медленные карты.",
  4: "Управление ходами и событиями. Цена — столько эссенции каждой из четырёх стихий.",
};

/** Все карты и события «5-го элемента» — так, как они выглядят в игре. */
export function FifthGallery() {
  const [el, setEl] = useState<El | "all" | "events">("all");
  const groups: El[] = el === "all" ? [0, 1, 2, 3, 4] : el === "events" ? [] : [el];
  return (
    <section className="fifth fifth-gallery" aria-labelledby="fifth-gallery-title">
      <h2 id="fifth-gallery-title" className="section-title">
        Все карты: {CARDS.length} в колоде и {EVENTS.length} событий Времени
      </h2>
      <div className="fifth-filter" role="group" aria-label="Показать">
        <button type="button" className={`chip${el === "all" ? " is-on" : ""}`} aria-pressed={el === "all"} onClick={() => setEl("all")}>
          Все карты
        </button>
        {([0, 1, 2, 3, 4] as El[]).map((e) => (
          <button key={e} type="button" className={`chip el-${e}${el === e ? " is-on" : ""}`} aria-pressed={el === e} onClick={() => setEl(e)}>
            <ElementIcon el={e} size={14} /> {EL_NAME[e]}
          </button>
        ))}
        <button type="button" className={`chip${el === "events" ? " is-on" : ""}`} aria-pressed={el === "events"} onClick={() => setEl("events")}>
          События
        </button>
      </div>

      {groups.map((g) => (
        <section key={g} className="fifth-gallery-group" aria-labelledby={`fg-${g}`}>
          <h3 id={`fg-${g}`} className={`fifth-gallery-head el-${g}`}>
            <ElementIcon el={g} size={22} />
            <span>
              {EL_NAME[g]} <small>· {CARDS.filter((c) => c.el === g).length} карт</small>
            </span>
          </h3>
          <p className="muted fifth-gallery-about">{ABOUT[g]}</p>
          <div className="fifth-gallery-grid">
            {CARDS.filter((c) => c.el === g).map((c) => (
              <FifthCard key={c.id} card={c} />
            ))}
          </div>
        </section>
      ))}

      {(el === "all" || el === "events") && (
        <section className="fifth-gallery-group" aria-labelledby="fg-events">
          <h3 id="fg-events" className="fifth-gallery-head el-4">
            <ElementIcon el={4} size={22} />
            <span>
              События Времени <small>· {EVENTS.length}</small>
            </span>
          </h3>
          <p className="muted fifth-gallery-about">
            Одно событие наступает каждые 4 хода (раз в два хода каждого игрока) и действует на обоих одинаково. Эпоха длится до следующего события: карты её
            стихии дешевле на {DEFAULT_PARAMS.eraDiscount}.
          </p>
          <div className="fifth-gallery-grid">
            {EVENTS.map((ev) => (
              <div key={ev.id} className={`fcard fevent${ev.era !== undefined ? ` fcard-${ev.era}` : " fcard-4"}`}>
                <span className="fc-top">
                  <span className="fc-cost">
                    <ElementIcon el={ev.era ?? 4} size={14} />
                  </span>
                  <span className="fc-el">{ev.era !== undefined ? `Эпоха ${EL_GEN[ev.era]}` : "Событие"}</span>
                </span>
                <span className="fc-name">{ev.name}</span>
                <span className="fc-text">
                  <span>{ev.text}</span>
                </span>
              </div>
            ))}
          </div>
        </section>
      )}
    </section>
  );
}
