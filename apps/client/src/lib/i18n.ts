import i18n from "i18next";
import { initReactI18next } from "react-i18next";

import en from "@schemas/i18n/en.json";
import uk from "@schemas/i18n/uk.json";

export const LANGUAGES = [
  { code: "uk", label: "Українська" },
  { code: "en", label: "English" },
] as const;

const saved = typeof localStorage !== "undefined" ? localStorage.getItem("platlot.lang") : null;

void i18n.use(initReactI18next).init({
  resources: { uk: { translation: uk }, en: { translation: en } },
  lng: saved ?? "uk",
  fallbackLng: "uk",
  // Keys contain dots ("field.parcel.area_ha"); keep them flat.
  keySeparator: false,
  interpolation: { escapeValue: false, prefix: "{", suffix: "}" },
});

i18n.on("languageChanged", (lng) => {
  localStorage.setItem("platlot.lang", lng);
  document.documentElement.lang = lng;
});

export default i18n;
