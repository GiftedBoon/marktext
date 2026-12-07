import { getTranslation } from 'common/i18n'
import { getCurrentLanguage } from '../i18n'

/** Main-process translation that falls back to English for keys a locale has not translated. */
export const tr = (key: string, params: Record<string, string | number> = {}): string => {
  const translated = getTranslation(key, getCurrentLanguage(), params)
  return translated === key ? getTranslation(key, 'en', params) : translated
}

export const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)
