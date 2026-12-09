import i18n from "i18next"
import { initReactI18next } from "react-i18next"

import { ar } from "@/locales/ar"
import { en } from "@/locales/en"

export const languages = [
  { code: "en", label: "English" },
  { code: "ar", label: "العربية" },
] as const
export type Language = (typeof languages)[number]["code"]

const KEY = "language"

function storedLanguage(): Language {
  try {
    const value = localStorage.getItem(KEY)
    if (value === "en" || value === "ar") return value
  } catch {
    // Storage can be blocked; fall back to English.
  }
  return "en"
}

/** Keeps `<html lang dir>` in step with the language, so layouts flip for Arabic. */
function applyDocumentLanguage(lng: string) {
  document.documentElement.lang = lng
  document.documentElement.dir = i18n.dir(lng)
}

void i18n.use(initReactI18next).init({
  resources: { en: { translation: en }, ar: { translation: ar } },
  lng: storedLanguage(),
  fallbackLng: "en",
  interpolation: { escapeValue: false },
})
applyDocumentLanguage(i18n.language)
i18n.on("languageChanged", (lng) => {
  applyDocumentLanguage(lng)
  try {
    localStorage.setItem(KEY, lng)
  } catch {
    // Not saved; the choice lasts until reload.
  }
})

export default i18n
