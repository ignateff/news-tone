import { ColorSchemeScript, mantineHtmlProps } from "@mantine/core";
import type { ReactNode } from "react";
// Mantine first, then the app styles: the local stylesheet owns the layout of
// the legacy form/result sections and must win over Mantine's base styles.
import "@mantine/core/styles.css";
import "./globals.css";
import { AppHeader } from "./_components/AppHeader";
import { ThemeProvider } from "./ThemeProvider";

export const metadata = {
  title: "Оценка подачи новости",
  description: "Разбор приёмов подачи русскоязычной новости с дословными цитатами.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="ru" {...mantineHtmlProps}>
      <head>
        {/* Applies the stored colour scheme before the first paint. */}
        <ColorSchemeScript defaultColorScheme="light" />
      </head>
      <body>
        <ThemeProvider>
          <AppHeader />
          {children}
        </ThemeProvider>
      </body>
    </html>
  );
}
