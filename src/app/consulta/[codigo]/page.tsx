import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { codigoDeConsultaBemFormado } from '../../../server/contratos/consulta.ts';
import { origemPublicaMetadata } from '../../../utils/origem-publica.ts';
import { ConteudoConsulta } from './conteudo.tsx';
import { EsqueletoConsulta } from './esqueleto.tsx';

export const dynamic = 'force-dynamic';

const tituloConsulta = 'Consulta de contrato';
const descricaoConsulta = 'Consulta de estado e de parcelas pagas de um contrato.';

export const metadata: Metadata = {
  metadataBase: origemPublicaMetadata(process.env.BETTER_AUTH_URL),
  title: tituloConsulta,
  description: descricaoConsulta,
  robots: { index: false, follow: false },
  openGraph: {
    type: 'website',
    locale: 'pt_BR',
    siteName: 'Controle de empréstimos',
    title: tituloConsulta,
    description: descricaoConsulta,
    images: [
      {
        url: '/og/consulta.png',
        width: 1200,
        height: 630,
        alt: tituloConsulta,
        type: 'image/png',
      },
    ],
  },
  twitter: {
    card: 'summary_large_image',
    title: tituloConsulta,
    description: descricaoConsulta,
    images: ['/og/consulta.png'],
  },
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
