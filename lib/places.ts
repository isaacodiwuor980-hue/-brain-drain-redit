/** Fixed choices for Circle language and location, so neither can be made up. */

const COUNTRY_CODES = (
  "DZ AO BJ BW BF BI CM CV CF TD KM CG CD CI DJ EG GQ ER SZ ET GA GM GH GN GW KE LS LR LY MG MW ML MR MU MA MZ NA NE NG RW ST SN SC SL SO ZA SS SD TZ TG TN UG ZM ZW " +
  "AF AM AZ BH BD BT BN KH CN CY GE IN ID IR IQ IL JP JO KZ KW KG LA LB MY MV MN MM NP KP OM PK PS PH QA SA SG KR LK SY TW TJ TH TL TR TM AE UZ VN YE " +
  "AL AD AT BY BE BA BG HR CZ DK EE FI FR DE GR HU IS IE IT XK LV LI LT LU MT MD MC ME NL MK NO PL PT RO RU SM RS SK SI ES SE CH UA GB VA " +
  "AG BS BB BZ CA CR CU DM DO SV GD GT HT HN JM MX NI PA KN LC VC TT US AR BO BR CL CO EC GY PY PE SR UY VE " +
  "AU FJ KI MH FM NR NZ PW PG WS SB TO TV VU"
).split(" ");

export const ANYWHERE = "Anywhere (online)";

export function countryNames(): string[] {
  const names = new Intl.DisplayNames(["en"], { type: "region" });
  return COUNTRY_CODES.map((code) => names.of(code) ?? code).sort((a, b) => a.localeCompare(b));
}

export const CIRCLE_LANGUAGES = [
  "English", "Kiswahili", "Dholuo", "Gĩkũyũ", "Luhya", "Kalenjin", "Kamba", "Amharic", "Arabic",
  "Bengali", "Chinese", "Dutch", "French", "German", "Hausa", "Hindi", "Igbo", "Indonesian",
  "Italian", "Japanese", "Korean", "Lingala", "Portuguese", "Russian", "Somali", "Spanish",
  "Turkish", "Urdu", "Yoruba", "Zulu",
];
