"use client";

import { MantineProvider } from "@mantine/core";
import type { ReactNode } from "react";
import { cssVariablesResolver, theme } from "./theme";

/**
 * Client boundary for Mantine.
 *
 * The provider generates the theme's CSS variables and exposes React context,
 * so it has to be a client component; `layout.tsx` stays a server component and
 * renders this wrapper around the page. The colour scheme is managed by Mantine
 * (localStorage key `mantine-color-scheme-value`) and hydrated without a flash
 * of the wrong scheme by `ColorSchemeScript` in the document head.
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
