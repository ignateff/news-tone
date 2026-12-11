import type { ReactNode } from "react";
import "./globals.css";

export const metadata = {
  title: "Оценка подачи новости",
  description: "Разбор приёмов подачи русскоязычной новости с дословными цитатами.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="ru">
      <body>{children}</body>
    </html>
  );
}
