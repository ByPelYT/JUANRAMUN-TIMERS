const ISO_REGION_CODES = `
  AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ
  BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ
  CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ
  DE DJ DK DM DO DZ
  EC EE EG EH ER ES ET
  FI FJ FK FM FO FR
  GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY
  HK HM HN HR HT HU
  ID IE IL IM IN IO IQ IR IS IT
  JE JM JO JP
  KE KG KH KI KM KN KP KR KW KY KZ
  LA LB LC LI LK LR LS LT LU LV LY
  MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ
  NA NC NE NF NG NI NL NO NP NR NU NZ
  OM
  PA PE PF PG PH PK PL PM PN PR PS PT PW PY
  QA
  RE RO RS RU RW
  SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ
  TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ
  UA UG UM US UY UZ
  VA VC VE VG VI VN VU
  WF WS
  YE YT
  ZA ZM ZW
`;

function normalizeCountryName(country: string): string {
  return country
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .toLowerCase();
}

const countryCodes = new Map<string, string>();
const regionNames =
  typeof Intl.DisplayNames === "undefined"
    ? null
    : new Intl.DisplayNames(["es"], { type: "region" });

if (regionNames) {
  for (const code of ISO_REGION_CODES.trim().split(/\s+/)) {
    const name = regionNames.of(code);
    if (name) countryCodes.set(normalizeCountryName(name), code);
  }
}

const countryAliases: Record<string, string> = {
  "antigua y barbuda": "AG",
  "bosnia-herzegovina": "BA",
  birmania: "MM",
  "brunei darussalam": "BN",
  "cabo verde": "CV",
  "corea del norte": "KP",
  "corea del sur": "KR",
  "costa de marfil": "CI",
  "emiratos arabes unidos": "AE",
  "estados unidos de america": "US",
  "guinea ecuatorial": "GQ",
  "macedonia del norte": "MK",
  "micronesia (estados federados de)": "FM",
  "paises bajos": "NL",
  "republica checa": "CZ",
  "republica democratica del congo": "CD",
  "republica del congo": "CG",
  "republica dominicana": "DO",
  "republica islamica de iran": "IR",
  "republica popular democratica de corea": "KP",
  "republica de corea": "KR",
  "republica unida de tanzania": "TZ",
  "santa sede": "VA",
  "siria": "SY",
  "sudan del sur": "SS",
  "taiwan": "TW",
  "territorios palestinos": "PS",
  "trinidad y tobago": "TT",
  "union de las comoras": "KM",
  "venezuela (republica bolivariana de)": "VE",
  "vietnam": "VN",
  "wallis y futuna": "WF",
  "yibuti": "DJ",
  "zimbabwe": "ZW",
  "estados unidos": "US",
  "eeuu": "US",
  usa: "US",
};

for (const [name, code] of Object.entries(countryAliases)) {
  countryCodes.set(normalizeCountryName(name), code);
}

function regionalFlag(code: string): string {
  return String.fromCodePoint(
    ...code
      .toUpperCase()
      .split("")
      .map((letter) => 0x1f1e6 + letter.charCodeAt(0) - 65),
  );
}

export function getCountryFlag(country: string): string {
  const code = countryCodes.get(normalizeCountryName(country));
  return code ? regionalFlag(code) : "🏳️";
}
