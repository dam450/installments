import Link from 'next/link';
import { FormularioAcao } from '../_componentes/formulario-acao.tsx';
import { classeEstado, formatarDataCivil, formatarMoeda } from '@/utils/formato.ts';
import { listarDevedoresPainel, listarPainel } from '../../server/painel/consultas.ts';
import { dataCivilSaoPaulo, obterPool } from '../../server/runtime.ts';
import { criarContratoAction, criarDevedorAction } from './actions.ts';
import { exigirSessaoPainel } from './guard.ts';

export const dynamic = 'force-dynamic';

export default async function PainelPage() {
  await exigirSessaoPainel();
  const pool = obterPool();
  const hoje = dataCivilSaoPaulo();
  const [lista, devedores] = await Promise.all([
    listarPainel(pool, hoje),
    listarDevedoresPainel(pool),
  ]);
  const contratos = lista.contratos;
  const emAndamento = contratos.filter(contrato => contrato.projecao.estado === 'Em andamento').length;
  const quitados = contratos.filter(contrato => contrato.projecao.estado === 'Quitado').length;
  const saldoTotal = contratos.reduce((soma, contrato) => soma + contrato.projecao.saldoCentavos, 0);

  return (
    <>
      <section className="cartao">
        <h2 className="titulo-secao">Visão geral</h2>
        <div className="indicadores">
          <div className="indicador">
            Contratos
            <strong>{contratos.length}</strong>
          </div>
          <div className="indicador">
            Em andamento
            <strong>{emAndamento}</strong>
          </div>
          <div className="indicador">
            Quitados
            <strong>{quitados}</strong>
          </div>
          <div className="indicador">
            Saldo em aberto
            <strong>{formatarMoeda(saldoTotal)}</strong>
          </div>
        </div>
      </section>

      <div className="grade">
        <section className="cartao">
          <h2 className="titulo-secao">Cadastrar devedor</h2>
          <FormularioAcao acao={criarDevedorAction} rotulo="Cadastrar devedor">
            <label>
              Nome
              <input name="nome" type="text" required autoComplete="off" />
            </label>
          </FormularioAcao>
        </section>

        <section className="cartao">
          <h2 className="titulo-secao">Novo contrato</h2>
          {devedores.length === 0 ? (
            <p className="texto-secundario">Cadastre um devedor antes de criar um contrato.</p>
          ) : (
            <FormularioAcao acao={criarContratoAction} rotulo="Criar contrato">
              <label>
                Devedor
                <select name="devedorId" required defaultValue="">
                  <option value="" disabled>Selecione…</option>
                  {devedores.map(devedor => (
                    <option key={devedor.id} value={devedor.id}>{devedor.nome}</option>
                  ))}
                </select>
              </label>
              <label>
                Item
                <input name="item" type="text" required autoComplete="off" />
              </label>
              <label>
                Valor total (R$)
                <input name="valor" type="text" inputMode="decimal" placeholder="1200,00" required autoComplete="off" />
              </label>
              <label>
                Quantidade de parcelas
                <input name="quantidadeParcelas" type="text" inputMode="numeric" placeholder="12" required autoComplete="off" />
              </label>
              <label>
                Primeiro vencimento
                <input name="primeiroVencimento" type="date" defaultValue={hoje} required />
              </label>
            </FormularioAcao>
          )}
        </section>
      </div>

      <section className="cartao">
        <h2 className="titulo-secao">Contratos</h2>
        {contratos.length === 0 ? (
          <p className="texto-secundario">Nenhum contrato cadastrado.</p>
        ) : (
          <div className="tabela-wrap">
            <table>
              <caption className="sr-only">Contratos cadastrados</caption>
              <thead>
                <tr>
                  <th scope="col">Devedor</th>
                  <th scope="col">Item</th>
                  <th scope="col">Total</th>
                  <th scope="col">Pago</th>
                  <th scope="col">Saldo</th>
                  <th scope="col">Estado</th>
                  <th scope="col">Parcelas</th>
                  <th scope="col">Primeiro vencimento</th>
                  <th scope="col">Ações</th>
                </tr>
              </thead>
              <tbody>
                {contratos.map(contrato => (
                  <tr key={contrato.id}>
                    <td>{contrato.devedor.nome}</td>
                    <td>{contrato.item}</td>
                    <td>{formatarMoeda(contrato.termos.totalCentavos)}</td>
                    <td>{formatarMoeda(contrato.projecao.totalPagoCentavos)}</td>
                    <td>{formatarMoeda(contrato.projecao.saldoCentavos)}</td>
                    <td>
                      <span className={`etiqueta ${classeEstado(contrato.projecao.estado)}`}>
                        {contrato.projecao.estado}
                      </span>
                    </td>
                    <td>{contrato.termos.quantidadeParcelas}</td>
                    <td>{formatarDataCivil(contrato.termos.primeiroVencimento)}</td>
                    <td>
                      <Link href={`/painel/contratos/${contrato.id}`}>Abrir</Link>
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
