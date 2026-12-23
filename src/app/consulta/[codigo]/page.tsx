import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { codigoDeConsultaBemFormado } from '../../../server/contratos/consulta.ts';
import { ConteudoConsulta } from './conteudo.tsx';
import { EsqueletoConsulta } from './esqueleto.tsx';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Consulta de contrato — Controle de empréstimos',
  robots: { index: false, follow: false },
};

export default async function ConsultaPage({ params }: { params: Promise<{ codigo: string }> }) {
  const { codigo } = await params;
  if (!codigoDeConsultaBemFormado(codigo)) notFound();

  return (
    <main>
      <header className="cabecalho">
        <div>
          <h1>Consulta de contrato</h1>
          <p className="texto-secundario">Consulta pública somente leitura.</p>
        </div>
      </header>
      <Suspense fallback={<EsqueletoConsulta />}>
        <ConteudoConsulta codigo={codigo} />
      </Suspense>
    </main>
  );
}
