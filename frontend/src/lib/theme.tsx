import React, { createContext, useContext, useEffect, useState } from 'react';

export type Theme = 'light' | 'dark' | 'solarized-dark' | 'system';
export type ResolvedTheme = 'light' | 'dark' | 'solarized-dark';

interface ThemeContextType {
  theme: Theme;
  setTheme: (theme: Theme) => void;
  actualTheme: 'light' | 'dark';
}

const ThemeContext = createContext<ThemeContextType | undefined>(undefined);

function applyTheme(theme: ResolvedTheme) {
  const root = document.documentElement;
  const isDark = theme !== 'light';
  root.classList.toggle('dark', isDark);
  root.classList.toggle('solarized-dark', theme === 'solarized-dark');
  root.dataset.theme = theme;
  root.style.setProperty('color-scheme', isDark ? 'dark' : 'light');
}

function getSystemTheme(): 'light' | 'dark' {
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export function resolveTheme(theme: Theme): ResolvedTheme {
  return theme === 'system' ? getSystemTheme() : theme;
}

function actualThemeOf(theme: ResolvedTheme): 'light' | 'dark' {
  return theme === 'light' ? 'light' : 'dark';
}

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const [theme, setThemeState] = useState<Theme>('system');

  const [actualTheme, setActualTheme] = useState<'light' | 'dark'>(() => getSystemTheme());

  const setTheme = (newTheme: Theme) => {
    setThemeState(newTheme);

    const resolvedTheme = resolveTheme(newTheme);
    setActualTheme(actualThemeOf(resolvedTheme));
    applyTheme(resolvedTheme);
  };

  useEffect(() => {
    // Apply initial theme
    const resolvedTheme = resolveTheme(theme);
    setActualTheme(actualThemeOf(resolvedTheme));
    applyTheme(resolvedTheme);

    // Listen for system theme changes when theme is 'system'
    if (theme === 'system') {
      const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
      const handleChange = () => {
        const newSystemTheme = getSystemTheme();
        setActualTheme(actualThemeOf(newSystemTheme));
        applyTheme(newSystemTheme);
      };

      mediaQuery.addEventListener('change', handleChange);
      return () => mediaQuery.removeEventListener('change', handleChange);
    }
  }, [theme]);

  return (
    <ThemeContext.Provider value={{ theme, setTheme, actualTheme }}>
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme() {
  const context = useContext(ThemeContext);
  if (context === undefined) {
    throw new Error('useTheme must be used within a ThemeProvider');
  }
  return context;
}
