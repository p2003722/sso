'use client';

import { useRef } from 'react';
import { useServerInsertedHTML } from 'next/navigation';

export default function ThemeScript() {
  const insertedRef = useRef(false);

  useServerInsertedHTML(() => {
    if (insertedRef.current) return null;
    insertedRef.current = true;
    return (
      <script
        dangerouslySetInnerHTML={{
          __html: `
            (function() {
              try {
                var stored = localStorage.getItem('sso_theme');
                var prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
                var theme = 'light';
                if (stored === 'dark') {
                  theme = 'dark';
                } else if (stored === 'light') {
                  theme = 'light';
                } else {
                  theme = prefersDark ? 'dark' : 'light';
                }
                document.documentElement.classList.toggle('dark', theme === 'dark');
                document.documentElement.setAttribute('data-theme', theme);
                document.documentElement.style.colorScheme = theme;
              } catch (e) {}
            })();
          `,
        }}
      />
    );
  });

  return null;
}
