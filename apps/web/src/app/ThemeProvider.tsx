"use client";

import { MantineProvider } from "@mantine/core";
import type { ReactNode } from "react";
import { cssVariablesResolver, theme } from "./theme";

/**
 * Client boundary for Mantine.
 *
 * The provider generates the theme's CSS variables and exposes React context,
 * so it has to be a client component; `layout.tsx` stays a server component and
 * renders this wrapper around the page. Mantine keeps the reader's colour
 * scheme under its own browser key (`mantine-color-scheme-value`) and
 * `ColorSchemeScript` in the document head hydrates it without a flash of the
 * wrong scheme. That key is the only thing the app puts in the browser: the
 * analysed text never reaches storage (see `test/redesign-boundaries.test.ts`).
 */
export function ThemeProvider({ children }: { children: ReactNode }) {
  return (
    <MantineProvider
      theme={theme}
      cssVariablesResolver={cssVariablesResolver}
      defaultColorScheme="light"
    >
      {children}
    </MantineProvider>
  );
}
