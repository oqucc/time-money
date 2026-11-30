/**
 * Каталог стран для индекса продуктовой корзины (решение основателя от 30.11.2026:
 * крупные страны мира без США и ЕС, только продуктовые корзины).
 *
 * `people` — сколько человек покрывает публикуемая корзина (для пересчёта на одного).
 * `hint` — что именно искать. Подсказки проверены там, где помечено `verified`.
 */
export type CatalogCountry = {
  code: string;
  ru: string;
  en: string;
  currency: string;
  group: "emerging" | "developed";
  people: number;
  sourceName: string;
  sourceUrl: string;
  hintRu: string;
  hintEn: string;
  verified?: boolean;
};

export const COUNTRY_CATALOG: CatalogCountry[] = [
  {
    code: "BR", ru: "Бразилия", en: "Brazil", currency: "BRL", group: "emerging", people: 1,
    sourceName: "DIEESE / Conab", sourceUrl: "https://www.dieese.org.br/cesta/",
    hintRu: "Cesta básica de alimentos — стоимость корзины на одного взрослого в месяц (берите Сан-Паулу или среднее по столицам).",
    hintEn: "Cesta básica de alimentos — monthly basket per adult (São Paulo or the average of capitals).",
    verified: true,
  },
  {
    code: "MX", ru: "Мексика", en: "Mexico", currency: "MXN", group: "emerging", people: 1,
    sourceName: "INEGI", sourceUrl: "https://www.inegi.org.mx/",
    hintRu: "Líneas de Pobreza → «canasta alimentaria» (línea de pobreza extrema por ingresos), городская, на человека в месяц.",
    hintEn: "Líneas de Pobreza → urban “canasta alimentaria” (extreme poverty line), per person per month.",
    verified: true,
  },
  {
    code: "AR", ru: "Аргентина", en: "Argentina", currency: "ARS", group: "emerging", people: 1,
    sourceName: "INDEC", sourceUrl: "https://www.indec.gob.ar/",
    hintRu: "Canasta Básica Alimentaria (CBA) — значение для «adulto equivalente» (один взрослый), Gran Buenos Aires.",
    hintEn: "Canasta Básica Alimentaria (CBA) — the “adulto equivalente” value (one adult), Gran Buenos Aires.",
    verified: true,
  },
  {
    code: "RU", ru: "Россия", en: "Russia", currency: "RUB", group: "emerging", people: 1,
    sourceName: "Росстат", sourceUrl: "https://rosstat.gov.ru/",
    hintRu: "«Стоимость условного (минимального) набора продуктов питания» в среднем по России, на человека в месяц.",
    hintEn: "“Cost of the minimum set of food products”, Russia average, per person per month.",
    verified: true,
  },
  {
    code: "TR", ru: "Турция", en: "Turkey", currency: "TRY", group: "emerging", people: 4,
    sourceName: "TÜRK-İŞ", sourceUrl: "https://www.turkis.org.tr/",
    hintRu: "«Açlık sınırı» (порог голода) — расходы на еду семьи из 4 человек в месяц. Вводите как есть, делитель уже 4.",
    hintEn: "“Açlık sınırı” (hunger line) — monthly food spending of a family of 4. Enter as is; the divisor is already 4.",
    verified: true,
  },
  {
    code: "ID", ru: "Индонезия", en: "Indonesia", currency: "IDR", group: "emerging", people: 1,
    sourceName: "BPS", sourceUrl: "https://www.bps.go.id/",
    hintRu: "«Garis Kemiskinan Makanan» — продуктовая часть линии бедности, на человека в месяц (публикуется раз в полгода).",
    hintEn: "“Garis Kemiskinan Makanan” — food part of the poverty line, per capita per month (twice a year).",
    verified: true,
  },
  {
    code: "KZ", ru: "Казахстан", en: "Kazakhstan", currency: "KZT", group: "emerging", people: 1,
    sourceName: "Бюро национальной статистики", sourceUrl: "https://stat.gov.kz/",
    hintRu: "Прожиточный минимум → продуктовая корзина (стоимость продуктовой части), на человека в месяц.",
    hintEn: "Subsistence minimum → food basket (food part), per person per month.",
  },
  {
    code: "ZA", ru: "ЮАР", en: "South Africa", currency: "ZAR", group: "emerging", people: 1,
    sourceName: "Stats SA", sourceUrl: "https://www.statssa.gov.za/",
    hintRu: "«Food Poverty Line» (FPL) — на человека в месяц (обновляется раз в год).",
    hintEn: "“Food Poverty Line” (FPL) — per person per month (updated yearly).",
  },
  {
    code: "PH", ru: "Филиппины", en: "Philippines", currency: "PHP", group: "emerging", people: 1,
    sourceName: "PSA", sourceUrl: "https://psa.gov.ph/",
    hintRu: "«Food threshold» — продуктовый порог, на человека в месяц (если дан на семью из 5 — поставьте 5).",
    hintEn: "“Food threshold”, per person per month (if given for a family of 5, set 5).",
  },
  {
    code: "EG", ru: "Египет", en: "Egypt", currency: "EGP", group: "emerging", people: 1,
    sourceName: "CAPMAS", sourceUrl: "https://www.capmas.gov.eg/",
    hintRu: "«Food poverty line» (линия продуктовой бедности) из обследования доходов и расходов, на человека в месяц.",
    hintEn: "“Food poverty line” from the income and expenditure survey, per person per month.",
  },
  {
    code: "NG", ru: "Нигерия", en: "Nigeria", currency: "NGN", group: "emerging", people: 1,
    sourceName: "NBS", sourceUrl: "https://nigerianstat.gov.ng/",
    hintRu: "Продуктовая линия бедности или стоимость минимальной продуктовой корзины, на человека в месяц. Данные редкие.",
    hintEn: "Food poverty line or minimum food basket cost, per person per month. Data is sparse.",
  },
  {
    code: "PK", ru: "Пакистан", en: "Pakistan", currency: "PKR", group: "emerging", people: 1,
    sourceName: "PBS", sourceUrl: "https://www.pbs.gov.pk/",
    hintRu: "Продуктовая линия бедности (food poverty line), на взрослого в месяц. Данные редкие.",
    hintEn: "Food poverty line, per adult per month. Data is sparse.",
  },
  {
    code: "BD", ru: "Бангладеш", en: "Bangladesh", currency: "BDT", group: "emerging", people: 1,
    sourceName: "BBS", sourceUrl: "https://bbs.gov.bd/",
    hintRu: "«Food poverty line» из HIES, на человека в месяц. Данные редкие.",
    hintEn: "“Food poverty line” from HIES, per person per month. Data is sparse.",
  },
  {
    code: "VN", ru: "Вьетнам", en: "Vietnam", currency: "VND", group: "emerging", people: 1,
    sourceName: "GSO", sourceUrl: "https://www.gso.gov.vn/",
    hintRu: "Продуктовая часть черты бедности, на человека в месяц. Данные редкие.",
    hintEn: "Food component of the poverty line, per person per month. Data is sparse.",
  },
  {
    code: "IN", ru: "Индия", en: "India", currency: "INR", group: "emerging", people: 1,
    sourceName: "MoSPI", sourceUrl: "https://www.mospi.gov.in/",
    hintRu: "Официальной ежемесячной продуктовой корзины нет. Можно оставить пустой.",
    hintEn: "No official monthly food basket. Can be left empty.",
  },
  {
    code: "CN", ru: "Китай", en: "China", currency: "CNY", group: "emerging", people: 1,
    sourceName: "NBS China", sourceUrl: "https://www.stats.gov.cn/",
    hintRu: "Единой продуктовой корзины нет; минимальные пособия (dibao) различаются по городам. Можно оставить пустой.",
    hintEn: "No single food basket; minimum allowances (dibao) vary by city. Can be left empty.",
  },
  {
    code: "JP", ru: "Япония", en: "Japan", currency: "JPY", group: "developed", people: 1,
    sourceName: "Statistics Bureau of Japan", sourceUrl: "https://www.stat.go.jp/",
    hintRu: "Развитая экономика: официальной минимальной продуктовой корзины обычно нет. Сдвигает медиану вверх.",
    hintEn: "Developed economy: usually no official minimum food basket. Pushes the median up.",
  },
  {
    code: "KR", ru: "Южная Корея", en: "South Korea", currency: "KRW", group: "developed", people: 1,
    sourceName: "KOSTAT", sourceUrl: "https://kostat.go.kr/",
    hintRu: "Развитая экономика: официальной минимальной продуктовой корзины обычно нет. Сдвигает медиану вверх.",
    hintEn: "Developed economy: usually no official minimum food basket. Pushes the median up.",
  },
  {
    code: "GB", ru: "Великобритания", en: "United Kingdom", currency: "GBP", group: "developed", people: 1,
    sourceName: "ONS", sourceUrl: "https://www.ons.gov.uk/",
    hintRu: "Развитая экономика: официальной минимальной продуктовой корзины обычно нет. Сдвигает медиану вверх.",
    hintEn: "Developed economy: usually no official minimum food basket. Pushes the median up.",
  },
  {
    code: "CA", ru: "Канада", en: "Canada", currency: "CAD", group: "developed", people: 1,
    sourceName: "Statistics Canada", sourceUrl: "https://www.statcan.gc.ca/",
    hintRu: "Развитая экономика: есть Market Basket Measure (годовой, не только еда). Сдвигает медиану вверх.",
    hintEn: "Developed economy: Market Basket Measure exists (yearly, not food-only). Pushes the median up.",
  },
  {
    code: "AU", ru: "Австралия", en: "Australia", currency: "AUD", group: "developed", people: 1,
    sourceName: "ABS", sourceUrl: "https://www.abs.gov.au/",
    hintRu: "Развитая экономика: официальной минимальной продуктовой корзины обычно нет. Сдвигает медиану вверх.",
    hintEn: "Developed economy: usually no official minimum food basket. Pushes the median up.",
  },
  {
    code: "SA", ru: "Саудовская Аравия", en: "Saudi Arabia", currency: "SAR", group: "developed", people: 1,
    sourceName: "GASTAT", sourceUrl: "https://www.stats.gov.sa/",
    hintRu: "Экономика с высоким доходом: официальной минимальной продуктовой корзины обычно нет.",
    hintEn: "High-income economy: usually no official minimum food basket.",
  },
];
