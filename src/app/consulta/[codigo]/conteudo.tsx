import { notFound } from 'next/navigation';
import {
  classeEstado,
  formatarDataCivil,
  formatarMoeda,
} from '@/utils/formato.ts';
import { consultarContratoPorCodigo } from '../../../server/contratos/consulta.ts';
import type { ConsultaPublicaContrato } from '../../../server/contratos/consulta.ts';
import { ErroNaoEncontrado } from '../../../server/erros.ts';
import { dataCivilSaoPaulo, obterPool } from '../../../server/runtime.ts';

export async function ConteudoConsulta({ codigo }: { codigo: string }) {
  const hoje = dataCivilSaoPaulo();
  let consulta: ConsultaPublicaContrato;
  try {
    consulta = await consultarContratoPorCodigo(obterPool(), codigo, hoje);
  } catch (erro) {
    if (erro instanceof ErroNaoEncontrado) notFound();
    return (
      <section className="cartao" role="alert">
        <h2 className="titulo-secao">Não foi possível carregar a consulta</h2>
        <p className="texto-secundario">Tente novamente em instantes.</p>
      </section>
    );
  }

  const { item, resumo, cronograma, pagamentos } = consulta;

  return (
    <>
      <section className="cartao">
        <div className="cabecalho">
          <div>
            <h2>{item}</h2>
            <p className="texto-secundario">
              Primeiro vencimento: {formatarDataCivil(resumo.primeiroVencimento)}
            </p>
          </div>
          <span className={`etiqueta ${classeEstado(resumo.estado)}`}>{resumo.estado}</span>
        </div>
        <dl className="indicadores">
          <div className="indicador">
            <dt>Valor total</dt>
            <dd><strong>{formatarMoeda(resumo.totalCentavos)}</strong></dd>
          </div>
          <div className="indicador">
            <dt>Total pago</dt>
            <dd><strong>{formatarMoeda(resumo.totalPagoCentavos)}</strong></dd>
          </div>
          <div className="indicador">
            <dt>Saldo</dt>
            <dd><strong>{formatarMoeda(resumo.saldoCentavos)}</strong></dd>
          </div>
          <div className="indicador">
            <dt>Parcelas</dt>
            <dd><strong>{resumo.quantidadeParcelas}</strong></dd>
          </div>
        </dl>
      </section>

      <section className="cartao">
        <h2 className="titulo-secao">Cronograma de parcelas</h2>
        <div className="tabela-wrap">
          <table>
            <caption className="sr-only">Cronograma de parcelas</caption>
            <thead>
              <tr>
                <th scope="col">Parcela</th>
                <th scope="col">Vencimento</th>
                <th scope="col">Valor</th>
                <th scope="col">Pago</th>
                <th scope="col">Saldo</th>
                <th scope="col">Estado</th>
              </tr>
            </thead>
            <tbody>
              {cronograma.map(parcela => (
                <tr key={parcela.numero}>
                  <td>{parcela.numero}</td>
                  <td>{formatarDataCivil(parcela.vencimento)}</td>
                  <td>{formatarMoeda(parcela.valorCentavos)}</td>
                  <td>{formatarMoeda(parcela.pagoCentavos)}</td>
                  <td>{formatarMoeda(parcela.saldoCentavos)}</td>
                  <td>
                    <span className={`etiqueta ${classeEstado(parcela.estado)}`}>{parcela.estado}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="cartao">
        <h2 className="titulo-secao">Histórico de pagamentos</h2>
        {pagamentos.length === 0 ? (
          <p className="texto-secundario">Nenhum pagamento registrado.</p>
        ) : (
          <div className="tabela-wrap">
            <table>
              <caption className="sr-only">Histórico de pagamentos</caption>
              <thead>
                <tr>
                  <th scope="col">Data do pagamento</th>
                  <th scope="col">Valor</th>
                  <th scope="col">Situação</th>
                </tr>
              </thead>
              <tbody>
                {pagamentos.map((pagamento, indice) => (
                  <tr key={`${pagamento.dataPagamento}-${indice}`}>
                    <td>{formatarDataCivil(pagamento.dataPagamento)}</td>
                    <td>{formatarMoeda(pagamento.valorCentavos)}</td>
                    <td>
                      {pagamento.estornado ? (
                        <span className="etiqueta estornado">Estornado</span>
                      ) : (
                        <span className="etiqueta paga">Recebido</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}
