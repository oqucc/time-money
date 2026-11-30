import { createContext, useContext, useMemo, useState, type ReactNode } from "react";
import type { Lang } from "./format";

const ru = {
  brand: "ВРЕМЯ ДЕНЬГИ",
  prototype: "Прототип в локальной сети. Подтверждение личности пока выполняет администратор, рыночная цена вводится вручную.",
  langSwitch: "EN",
  langSwitchLabel: "Switch to English",
  signIn: "Войти через Internet Identity",
  signingIn: "Открываю Internet Identity…",
  signOut: "Выйти",
  copy: "Скопировать",
  copied: "Скопировано",
  admin: "Управление",
  home: "Моё время",

  heroTitle: "Каждый час жизни\u00a0— один TIME",
  heroLead:
    "Время начисляется каждому подтверждённому человеку автоматически: 24 TIME в сутки, у всех одинаково. Скорость генезиса подстраивается так, чтобы цена часа держалась у стоимости минимальной потребительской корзины.",
  heroDemoCaption: "TIME, накопленные с момента, как вы открыли эту страницу",
  howTitle: "Как это работает",
  how1Title: "Войдите и запустите отсчёт",
  how1Text: "Вход — через Internet Identity: без пароля, ключ остаётся на вашем устройстве. С этой минуты время начинает копиться.",
  how2Title: "Подтвердите, что вы человек",
  how2Text: "Один человек — один поток времени. До подтверждения время копится не дольше 30 дней.",
  how3Title: "Получайте время в кошелёк",
  how3Text: "Накопленное выпускается токеном TIME по стандарту ICRC-1. Им можно платить и обменивать его.",

  startTitle: "Запустите свой отсчёт",
  startText: "Время начнёт копиться сразу. Чтобы получить его, нужно будет подтвердить, что вы человек.",
  startButton: "Запустить отсчёт",
  starting: "Запускаю…",

  accrued: "Накоплено",
  rate: "{rate} TIME в час",
  rateStopped: "Начисление остановлено",
  nextTime: "До следующего целого TIME",
  claim: "Получить накопленное",
  claimNothing: "Пока нечего получать",
  claiming: "Выпускаю в кошелёк…",
  claimed: "Получено {amount} TIME",
  claimLocked: "Получение откроется после подтверждения",
  wallet: "В кошельке",
  claimedTotal: "Получено всего",

  steps: "Ваш путь",
  step1: "Отсчёт запущен",
  step1Done: "{date}",
  step2: "Подтвердите, что вы человек",
  step2Pending: "Накопление остановится через {left}, если не подтвердить",
  step2Stopped: "30 дней прошли — новое время не копится, пока вы не подтвердите личность. Накопленное сохранено.",
  step2Done: "Подтверждено {date}",
  step2WorldId: "Подтверждение через World ID появится на следующем этапе. В прототипе это делает администратор.",
  step3: "Получайте время",
  step3Pending: "Станет доступно после подтверждения",
  step3Done: "Получений: {count}",

  regTitle: "Скорость генезиса",
  regLead:
    "Если рыночная цена TIME ниже стоимости часа корзины, скорость снижается, а разница уходит в казну проекта. Шаг — не больше 2% в сутки.",
  regSpeed: "Текущая скорость",
  regTarget: "Цель: стоимость часа корзины",
  regMarket: "Рыночная цена TIME",
  regNoData: "нет данных",
  regStatusActive: "Регулятор работает",
  regStatusSafe: "Безопасный режим: {reason}. Скорость заморожена.",
  regStatusNotStarted: "Регулятор ещё не запускался",
  regLastTick: "Последний шаг {date}",

  basketTitle: "Индекс минимальной корзины",
  basketLead:
    "Медиана минимальных потребительских корзин нескольких развивающихся стран в долларах, скользящая средняя за {days} дней. Делим на 730 часов — получаем цель для цены одного TIME.",
  basketSma: "Средняя за {counted} из {days} дней",
  basketMedian: "Медиана сегодня",
  basketEmpty: "Корзины стран ещё не внесены.",
  colCountry: "Страна",
  colBasket: "Корзина в месяц",
  colUsd: "В долларах",
  colPeriod: "Данные на",
  colSource: "Источник",
  sourceLink: "отчёт",

  netTitle: "Сеть",
  netUsers: "Участников",
  netVerified: "Подтверждено",
  netMinted: "Выпущено TIME",
  netTreasury: "В казне TIME",

  adminTitle: "Управление",
  adminOnly: "Этот раздел доступен только администраторам.",
  adminUsers: "Участники",
  adminVerify: "Подтвердить",
  adminRevoke: "Отозвать",
  adminNullifier: "Идентификатор человека у провайдера",
  adminNullifierHint: "Должен быть уникальным: один человек — один аккаунт.",
  adminVerified: "Подтверждён",
  adminNotVerified: "Не подтверждён",
  adminRegistered: "Зарегистрирован",
  adminNoUsers: "Пока никто не запустил отсчёт.",
  adminMore: "Показать ещё",
  adminMarket: "Рыночная цена",
  adminMarketHint: "Пока пула на бирже нет, цену 1 TIME в долларах вводит администратор.",
  adminPrice: "Цена 1 TIME, USD",
  adminSetPrice: "Установить цену",
  adminPriceSet: "Цена установлена",
  adminTick: "Сделать шаг регулятора",
  adminTickDone: "Шаг выполнен: скорость {before} → {after}",
  adminBasket: "Корзины стран",
  adminBasketHint:
    "Внесите стоимость минимальной корзины на человека в месяц из официального отчёта и курс валюты. Изменение больше 30% без отметки «Подтверждаю скачок» отклоняется.",
  adminCode: "Код страны",
  adminName: "Название",
  adminCurrency: "Валюта",
  adminBasketLocal: "Корзина в месяц, в местной валюте",
  adminFx: "Курс: единиц валюты за 1 USD",
  adminPeriod: "Период отчёта",
  adminSourceUrl: "Ссылка на отчёт (https://)",
  adminSourceHash: "SHA-256 файла отчёта",
  adminForce: "Подтверждаю скачок больше 30%",
  adminSaveCountry: "Сохранить корзину",
  adminCountrySaved: "Корзина сохранена",
  adminEdit: "Изменить",
  adminRemove: "Удалить",
  adminRemoved: "Удалено",
  gridTitle: "Продуктовые корзины стран",
  gridLead:
    "Внесите стоимость продуктовой корзины из отчёта страны. Курс к доллару канистра берёт сама из Exchange Rate Canister (курсы центробанков) и обновляет раз в сутки; кнопка «Обновить курсы» запрашивает их сейчас. Медиана считается по всем заполненным странам. Черновики хранятся в этом браузере, пока вы их не сохраните.",
  gridMedian: "Медиана на человека в месяц. Стран учтено: {count}",
  gridPerHour: "Цель для 1 TIME: {price} за час",
  gridNeedData: "Заполните хотя бы одну страну",
  gridMean: "Среднее, для сравнения",
  gridInSystem: "Медиана в системе сейчас",
  gridSaveAll: "Сохранить изменённые ({count})",
  gridSaving: "Сохраняю…",
  gridSavedCount: "Сохранено стран: {count}",
  gridColWhere: "Где искать",
  gridColBasket: "Корзина в месяц, местная валюта",
  gridColFx: "Курс за 1 USD",
  gridFxRefresh: "Обновить курсы",
  gridFxRefreshing: "Запрашиваю курсы…",
  gridFxDone: "Курсы обновлены: {ok} из {total}",
  gridFxSource: "ЦБ, {date} · источников: {count}",
  gridFxManual: "нет в XRC — введите вручную",
  gridFxNone: "нажмите «Обновить курсы»",
  gridPerFamily: "на семью из {count}, делится автоматически",
  gridColLink: "Ссылка на отчёт",
  gridColUsd: "На человека, USD",
  gridColStatus: "Статус",
  gridDeveloped: "развитая",
  gridMedianMark: "медиана",
  gridSave: "Сохранить",
  gridForce: "скачок >30% верен",
  gridReset: "Сбросить",
  gridSaved: "В системе",
  gridEmpty: "Не заполнено",
  gridShowDeveloped: "Показать развитые экономики (Япония, Корея, Великобритания, Канада, Австралия, Саудовская Аравия)",
  adminParams: "Параметры",
  adminParamsHint: "Меняет только владелец. В прототипе — только просмотр.",
  adminAdmins: "Администраторы",
  adminAddAdmin: "Добавить администратора",
  adminPrincipal: "Principal",
  adminAdded: "Администратор добавлен",
  adminOwnerOnly: "Добавлять и удалять администраторов может только владелец.",
  adminNoAdmins: "Кроме владельца, администраторов нет.",

  errNoCanister: "Не найден адрес канистры. Откройте приложение через канистру фронтенда или запустите dev-сервер после деплоя.",
  errGeneric: "Не получилось: {message}",
  loading: "Загружаю…",
  retry: "Повторить",
  close: "Закрыть",
} as const;

type Dict = Record<keyof typeof ru, string>;

const en: Dict = {
  brand: "TIME IS MONEY",
  prototype: "Prototype on a local network. Personhood is confirmed by an administrator for now; the market price is entered by hand.",
  langSwitch: "RU",
  langSwitchLabel: "Переключить на русский",
  signIn: "Sign in with Internet Identity",
  signingIn: "Opening Internet Identity…",
  signOut: "Sign out",
  copy: "Copy",
  copied: "Copied",
  admin: "Admin",
  home: "My time",

  heroTitle: "Every hour of life is one TIME",
  heroLead:
    "Time flows to every verified person automatically: 24 TIME a day, the same for everyone. The genesis rate adjusts so that the price of an hour stays near the cost of a minimum consumer basket.",
  heroDemoCaption: "TIME accrued since you opened this page",
  howTitle: "How it works",
  how1Title: "Sign in and start your clock",
  how1Text: "Sign in with Internet Identity: no password, the key stays on your device. Your time starts accruing right away.",
  how2Title: "Prove you are a person",
  how2Text: "One person, one stream of time. Before verification, time accrues for at most 30 days.",
  how3Title: "Claim time to your wallet",
  how3Text: "Accrued time is minted as the ICRC-1 token TIME. You can pay with it and exchange it.",

  startTitle: "Start your clock",
  startText: "Time starts accruing immediately. To claim it, you will need to prove you are a person.",
  startButton: "Start my clock",
  starting: "Starting…",

  accrued: "Accrued",
  rate: "{rate} TIME per hour",
  rateStopped: "Accrual stopped",
  nextTime: "Until the next whole TIME",
  claim: "Claim accrued time",
  claimNothing: "Nothing to claim yet",
  claiming: "Minting to your wallet…",
  claimed: "Claimed {amount} TIME",
  claimLocked: "Claiming opens after verification",
  wallet: "In wallet",
  claimedTotal: "Claimed in total",

  steps: "Your path",
  step1: "Clock started",
  step1Done: "{date}",
  step2: "Prove you are a person",
  step2Pending: "Accrual stops in {left} unless you verify",
  step2Stopped: "30 days have passed. New time won't accrue until you verify. What you accrued is kept.",
  step2Done: "Verified {date}",
  step2WorldId: "Verification with World ID comes in the next stage. In the prototype an administrator does it.",
  step3: "Claim your time",
  step3Pending: "Available after verification",
  step3Done: "Claims: {count}",

  regTitle: "Genesis rate",
  regLead:
    "If the market price of TIME is below the hourly cost of the basket, the rate goes down and the difference goes to the project treasury. The step is at most 2% a day.",
  regSpeed: "Current rate",
  regTarget: "Target: hourly cost of the basket",
  regMarket: "Market price of TIME",
  regNoData: "no data",
  regStatusActive: "Regulator is running",
  regStatusSafe: "Safe mode: {reason}. The rate is frozen.",
  regStatusNotStarted: "Regulator has not run yet",
  regLastTick: "Last step {date}",

  basketTitle: "Minimum basket index",
  basketLead:
    "The median of minimum consumer baskets of several developing countries in dollars, as a {days}-day moving average. Divided by 730 hours, it becomes the target price of one TIME.",
  basketSma: "Average over {counted} of {days} days",
  basketMedian: "Median today",
  basketEmpty: "No country baskets yet.",
  colCountry: "Country",
  colBasket: "Basket per month",
  colUsd: "In dollars",
  colPeriod: "Data as of",
  colSource: "Source",
  sourceLink: "report",

  netTitle: "Network",
  netUsers: "Participants",
  netVerified: "Verified",
  netMinted: "TIME minted",
  netTreasury: "TIME in treasury",

  adminTitle: "Admin",
  adminOnly: "This section is for administrators only.",
  adminUsers: "Participants",
  adminVerify: "Verify",
  adminRevoke: "Revoke",
  adminNullifier: "Person identifier at the provider",
  adminNullifierHint: "Must be unique: one person, one account.",
  adminVerified: "Verified",
  adminNotVerified: "Not verified",
  adminRegistered: "Registered",
  adminNoUsers: "Nobody has started a clock yet.",
  adminMore: "Show more",
  adminMarket: "Market price",
  adminMarketHint: "Until there is an exchange pool, an administrator enters the USD price of 1 TIME.",
  adminPrice: "Price of 1 TIME, USD",
  adminSetPrice: "Set price",
  adminPriceSet: "Price set",
  adminTick: "Run a regulator step",
  adminTickDone: "Step done: rate {before} → {after}",
  adminBasket: "Country baskets",
  adminBasketHint:
    "Enter the monthly per-person cost of the minimum basket from the official report and the exchange rate. A change above 30% is rejected unless you tick “Confirm the jump”.",
  adminCode: "Country code",
  adminName: "Name",
  adminCurrency: "Currency",
  adminBasketLocal: "Basket per month, local currency",
  adminFx: "Rate: currency units per 1 USD",
  adminPeriod: "Report period",
  adminSourceUrl: "Report link (https://)",
  adminSourceHash: "SHA-256 of the report file",
  adminForce: "Confirm the jump above 30%",
  adminSaveCountry: "Save basket",
  adminCountrySaved: "Basket saved",
  adminEdit: "Edit",
  adminRemove: "Remove",
  adminRemoved: "Removed",
  gridTitle: "Country food baskets",
  gridLead:
    "Enter the food basket cost from the country report. The canister fetches the dollar rate itself from the Exchange Rate Canister (central bank rates) and refreshes it daily; “Refresh rates” fetches them now. The median covers every filled country. Drafts stay in this browser until you save them.",
  gridMedian: "Median per person per month. Countries counted: {count}",
  gridPerHour: "Target for 1 TIME: {price} per hour",
  gridNeedData: "Fill at least one country",
  gridMean: "Mean, for comparison",
  gridInSystem: "Median in the system now",
  gridSaveAll: "Save changed ({count})",
  gridSaving: "Saving…",
  gridSavedCount: "Countries saved: {count}",
  gridColWhere: "Where to look",
  gridColBasket: "Basket per month, local currency",
  gridColFx: "Rate per 1 USD",
  gridFxRefresh: "Refresh rates",
  gridFxRefreshing: "Fetching rates…",
  gridFxDone: "Rates refreshed: {ok} of {total}",
  gridFxSource: "Central banks, {date} · sources: {count}",
  gridFxManual: "not in XRC — enter manually",
  gridFxNone: "press “Refresh rates”",
  gridPerFamily: "for a family of {count}, divided automatically",
  gridColLink: "Report link",
  gridColUsd: "Per person, USD",
  gridColStatus: "Status",
  gridDeveloped: "developed",
  gridMedianMark: "median",
  gridSave: "Save",
  gridForce: "jump >30% is correct",
  gridReset: "Reset",
  gridSaved: "In system",
  gridEmpty: "Not filled",
  gridShowDeveloped: "Show developed economies (Japan, Korea, UK, Canada, Australia, Saudi Arabia)",
  adminParams: "Parameters",
  adminParamsHint: "Only the owner can change them. View only in the prototype.",
  adminAdmins: "Administrators",
  adminAddAdmin: "Add administrator",
  adminPrincipal: "Principal",
  adminAdded: "Administrator added",
  adminOwnerOnly: "Only the owner can add or remove administrators.",
  adminNoAdmins: "No administrators besides the owner.",

  errNoCanister: "Canister address not found. Open the app through the frontend canister, or start the dev server after deploying.",
  errGeneric: "Failed: {message}",
  loading: "Loading…",
  retry: "Retry",
  close: "Close",
};

export type Key = keyof typeof ru;
type T = (key: Key, vars?: Record<string, string | number>) => string;

const I18n = createContext<{ lang: Lang; setLang: (l: Lang) => void; t: T }>({
  lang: "ru",
  setLang: () => {},
  t: (k) => k,
});

function initialLang(): Lang {
  try {
    const saved = localStorage.getItem("lang");
    if (saved === "ru" || saved === "en") return saved;
  } catch {
    /* хранилище недоступно */
  }
  return navigator.language?.toLowerCase().startsWith("ru") ? "ru" : "en";
}

export function I18nProvider({ children }: { children: ReactNode }) {
  const [lang, setLangState] = useState<Lang>(initialLang);
  const value = useMemo(() => {
    const dict: Dict = lang === "ru" ? ru : en;
    const t: T = (key, vars) =>
      dict[key].replace(/\{(\w+)\}/g, (_, v: string) => (vars && v in vars ? String(vars[v]) : `{${v}}`));
    const setLang = (l: Lang) => {
      setLangState(l);
      document.documentElement.lang = l;
      try {
        localStorage.setItem("lang", l);
      } catch {
        /* хранилище недоступно */
      }
    };
    document.documentElement.lang = lang;
    return { lang, setLang, t };
  }, [lang]);
  return <I18n.Provider value={value}>{children}</I18n.Provider>;
}

export const useI18n = () => useContext(I18n);
