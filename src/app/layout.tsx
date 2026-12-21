import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import "@/styles/globals.css";

export const metadata: Metadata = {
  title: 'Controle de empréstimos',
  description: 'Painel administrativo e consulta de contratos de empréstimo.',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="pt-BR">
      <body>{children}</body>
    </html>
  );
}
