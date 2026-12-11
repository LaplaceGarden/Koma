import { useCallback, useEffect, useRef, useState } from 'react'
import { api } from '../api/client'
import { getMonoStack, getSansStack, getThemeMeta } from '../styles/themes'
import type { FontMonoId, FontSansId, ThemeId, UserPreferences } from '../types'

const STORAGE_KEY = 'koma-ui-prefs'

export const DEFAULT_PREFS: UserPreferences = {
  theme: 'monokai',
  darkTheme: 'monokai',
  lightTheme: 'latte',
  fontSans: 'koma',
  fontMono: 'jetbrains',
  fontSize: 14,
  monoScale: 100,
  disableContextMenu: true,
}

function loadLocalPrefs(): UserPreferences {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (raw) {
      const parsed = JSON.parse(raw)
      return {
        ...DEFAULT_PREFS,
        ...parsed,
        fontSize: Math.max(12, Math.min(18, Number(parsed.fontSize) || 14)),
        monoScale: Math.max(85, Math.min(125, Number(parsed.monoScale) || 100)),
        disableContextMenu:
          typeof parsed.disableContextMenu === 'boolean'
            ? parsed.disableContextMenu
            : DEFAULT_PREFS.disableContextMenu,
      }
    }
    const legacy = localStorage.getItem('koma-theme')
    if (legacy === 'latte' || legacy === 'monokai') {
      return { ...DEFAULT_PREFS, theme: legacy }
    }
  } catch {
    // ignore
  }
  return DEFAULT_PREFS
}

function applyPrefsToDocument(prefs: UserPreferences) {
  const root = document.documentElement
  root.setAttribute('data-theme', prefs.theme)
  root.style.setProperty('--font-sans', getSansStack(prefs.fontSans))
  root.style.setProperty('--font-mono', getMonoStack(prefs.fontMono))
  root.style.setProperty('--ui-font-size', `${prefs.fontSize}px`)
  root.style.setProperty('--mono-scale', String(prefs.monoScale / 100))
}

function hasStoredLocalPrefs(): boolean {
  try {
    return Boolean(localStorage.getItem(STORAGE_KEY) || localStorage.getItem('koma-theme'))
  } catch {
    return false
  }
}

export function usePreferences() {
  const hadLocalOnMountRef = useRef<boolean | null>(null)
  if (hadLocalOnMountRef.current === null) {
    hadLocalOnMountRef.current = hasStoredLocalPrefs()
  }
  const [prefs, setPrefs] = useState<UserPreferences>(loadLocalPrefs)
  const syncTimerRef = useRef<number | null>(null)
  const hydratedRef = useRef(false)
  const skipNextSyncRef = useRef(false)

  // Apply to DOM & localStorage whenever prefs change
  useEffect(() => {
    applyPrefsToDocument(prefs)
    if (hadLocalOnMountRef.current || hydratedRef.current) {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs))
      } catch {
        // ignore
      }
    }
    if (!hydratedRef.current) return
    if (skipNextSyncRef.current) {
      skipNextSyncRef.current = false
      return
    }
    if (syncTimerRef.current) window.clearTimeout(syncTimerRef.current)
    syncTimerRef.current = window.setTimeout(() => {
      api
        .updateSettings({
          ui_theme: prefs.theme,
          ui_dark_theme: prefs.darkTheme,
          ui_light_theme: prefs.lightTheme,
          ui_font_sans: prefs.fontSans,
          ui_font_mono: prefs.fontMono,
          ui_font_size: String(prefs.fontSize),
          ui_mono_scale: String(prefs.monoScale),
          ui_disable_context_menu: String(prefs.disableContextMenu),
        })
        .catch(() => {})
    }, 350)
  }, [prefs])

  // Globally disable browser native right-click context menu when enabled,
  // while preserving native paste/copy/save on inputs, textareas, contenteditable, and images.
  useEffect(() => {
    if (!prefs.disableContextMenu) return
    const handleContextMenu = (e: MouseEvent) => {
      if (
        e.target instanceof Element &&
        e.target.closest('input, textarea, [contenteditable="true"], [contenteditable=""], img')
      ) {
        return
      }
      e.preventDefault()
    }
    window.addEventListener('contextmenu', handleContextMenu)
    return () => window.removeEventListener('contextmenu', handleContextMenu)
  }, [prefs.disableContextMenu])

  // On initial mount, hydrate from SQLite settings if no local override existed
  useEffect(() => {
    const hadLocal = Boolean(hadLocalOnMountRef.current)
    api
      .getSettings()
      .then((s) => {
        if (!hadLocal && s.ui_theme) {
          skipNextSyncRef.current = true
          const hydrated: UserPreferences = {
            theme: (s.ui_theme as ThemeId) || DEFAULT_PREFS.theme,
            darkTheme: (s.ui_dark_theme as ThemeId) || DEFAULT_PREFS.darkTheme,
            lightTheme: (s.ui_light_theme as ThemeId) || DEFAULT_PREFS.lightTheme,
            fontSans: (s.ui_font_sans as FontSansId) || DEFAULT_PREFS.fontSans,
            fontMono: (s.ui_font_mono as FontMonoId) || DEFAULT_PREFS.fontMono,
            fontSize: Math.max(12, Math.min(18, Number(s.ui_font_size) || 14)),
            monoScale: Math.max(85, Math.min(125, Number(s.ui_mono_scale) || 100)),
            disableContextMenu:
              s.ui_disable_context_menu !== undefined
                ? s.ui_disable_context_menu !== 'false'
                : DEFAULT_PREFS.disableContextMenu,
          }
          setPrefs(hydrated)
          try {
            localStorage.setItem(STORAGE_KEY, JSON.stringify(hydrated))
          } catch {
            // ignore
          }
        }
      })
      .catch(() => {})
      .finally(() => {
        hydratedRef.current = true
      })
  }, [])

  const updatePrefs = useCallback((patch: Partial<UserPreferences>) => {
    setPrefs((prev) => {
      const next = { ...prev, ...patch }
      if (patch.theme) {
        const meta = getThemeMeta(patch.theme)
        if (meta.mode === 'dark') next.darkTheme = patch.theme
        else next.lightTheme = patch.theme
      }
      return next
    })
  }, [])

  const toggleDarkLight = useCallback(() => {
    setPrefs((prev) => {
      const curMeta = getThemeMeta(prev.theme)
      const nextTheme = curMeta.mode === 'dark' ? prev.lightTheme : prev.darkTheme
      return { ...prev, theme: nextTheme }
    })
  }, [])

  const resetPrefs = useCallback(() => {
    setPrefs(DEFAULT_PREFS)
  }, [])

  const themeMeta = getThemeMeta(prefs.theme)

  return {
    prefs,
    updatePrefs,
    toggleDarkLight,
    resetPrefs,
    themeMeta,
    isDark: themeMeta.mode === 'dark',
  }
}
