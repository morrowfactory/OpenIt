import labels from "./labels.json";

export const supportedLanguages = ["zh", "en", "es", "fr", "ru", "ja", "de", "ar"] as const;
export type Language = (typeof supportedLanguages)[number];
const storageKey = "openit.language";
const messages: Record<string, string[]> = labels;

function detectLanguage(): Language {
  if (typeof window === "undefined") return "zh";
  let preference = navigator.languages?.[0] || navigator.language;
  try { preference = localStorage.getItem(storageKey) || preference; } catch { /* private browsing */ }
  return supportedLanguages.find(code => code === preference?.toLowerCase().split("-")[0]) ?? "en";
}

export let locale = detectLanguage();

export function selectLanguage(next: Language) {
  locale = next;
  try { localStorage.setItem(storageKey, next); } catch { /* keep in memory */ }
}

// Only translate application copy. File names, CAD text and account data bypass this lookup.
export function ui(text: string, language = locale): string {
  if (language === "zh") return text;
  const key = text.trim().replace(/\s+/g, " ");
  const row = messages[key];
  return row ? text.replace(text.trim(), () => row[supportedLanguages.indexOf(language) - 1]) : text;
}

export function uiError(message?: string): string {
  if (!message) return "";
  if (message === "Invalid username or password") return ui("邮箱或密码错误");
  if (locale === "zh") return message;
  if (messages[message]) return ui(message);
  return /[\u3400-\u9fff]/.test(message) && !(locale === "ja" && /[\u3040-\u30ff]/.test(message))
    ? ui("操作失败")
    : message;
}
