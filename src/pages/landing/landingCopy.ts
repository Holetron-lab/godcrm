import en from '../../../shared/landing-copy.json';
import ru from '../../../shared/landing-locales/ru.json';
import fr from '../../../shared/landing-locales/fr.json';
import de from '../../../shared/landing-locales/de.json';
import zhCN from '../../../shared/landing-locales/zh-CN.json';

export const landingCopies = { en, ru, fr, de, 'zh-CN': zhCN } satisfies Record<string, typeof en>;
export type LandingLanguage = keyof typeof landingCopies;
export type LandingLabels = typeof en.ui;

export const landingLanguages: Array<{ code: LandingLanguage; label: string }> = [
  { code: 'en', label: en.ui.languageName },
  { code: 'ru', label: ru.ui.languageName },
  { code: 'fr', label: fr.ui.languageName },
  { code: 'de', label: de.ui.languageName },
  { code: 'zh-CN', label: zhCN.ui.languageName },
];

export function isLandingLanguage(value: string | null): value is LandingLanguage {
  return value !== null && Object.prototype.hasOwnProperty.call(landingCopies, value);
}

export function getInitialLandingLanguage(): LandingLanguage {
  try {
    const stored = localStorage.getItem('god-crm-landing-language');
    if (isLandingLanguage(stored)) return stored;
  } catch {
    // The language selector still works when browser storage is blocked.
  }
  const browser = navigator.language.toLowerCase();
  if (browser === 'zh' || browser === 'zh-cn' || browser === 'zh-sg' || browser.startsWith('zh-hans')) {
    return 'zh-CN';
  }
  const base = browser.split('-')[0];
  return isLandingLanguage(base) ? base : 'en';
}
