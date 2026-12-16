import { randomUUID } from 'node:crypto';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { FormularioAcao } from '../../../_componentes/formulario-acao.tsx';
import { FormularioPagamento } from '../../../_componentes/formulario-pagamento.tsx';
import {
  classeEstado,
  formatarDataCivil,
  formatarDataHora,
  formatarMoeda,
  textoMoeda,
} from '../../../formato.ts';
import { listarDevedoresPainel, obterDetalheContrato } from '../../../../server/painel/consultas.ts';
import { ErroNaoEncontrado } from '../../../../server/erros.ts';
import { dataCivilSaoPaulo, obterPool } from '../../../../server/runtime.ts';
import {
  estornarPagamentoAction,
  regenerarLinkAction,
  registrarPagamentoAction,
  revisarContratoAction,
} from '../../actions.ts';
import { exigirSessaoPainel } from '../../guard.ts';

export const dynamic = 'force-dynamic';

const UUID = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;

export default async function ContratoPage({ params }: { params: Promise<{ id: string }> }) {
  await exigirSessaoPainel();
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  const pool = obterPool();
  const hoje = dataCivilSaoPaulo();
  let detalhe;
  try {
    detalhe = await obterDetalheContrato(pool, id, hoje);
  } catch (erro) {
    if (erro instanceof ErroNaoEncontrado) notFound();
    throw erro;
  }
  const devedores = await listarDevedoresPainel(pool);
  const { contrato, projecao, revisoes, pagamentos } = detalhe;
  const codigoAtivo = contrato.codigoAcessoAtivo;
  const chaveInicial = randomUUID();

  return (
    <>
      <nav className="retorno">
        <Link href="/painel">← Voltar ao painel</Link>
      </nav>

      <section className="cartao">
        <div className="cabecalho">
          <div>
            <h2>{contrato.devedor.nome}</h2>
            <p className="texto-secundario">{contrato.item}</p>
          </div>
          <span className={`etiqueta ${classeEstado(projecao.estado)}`}>{projecao.estado}</span>
        </div>
        <div className="indicadores">
          <div className="indicador">
            Valor total
            <strong>{formatarMoeda(projecao.totalCentavos)}</strong>
          </div>
          <div className="indicador">
            Total pago
            <strong>{formatarMoeda(projecao.totalPagoCentavos)}</strong>
          </div>
          <div className="indicador">
            Saldo
            <strong>{formatarMoeda(projecao.saldoCentavos)}</strong>
          </div>
          <div className="indicador">
            Parcelas
            <strong>{projecao.parcelas.length}</strong>
          </div>
        </div>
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
              {projecao.parcelas.map(parcela => (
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

      <div className="grade">
        <section className="cartao">
          <h2 className="titulo-secao">Registrar pagamento</h2>
          {projecao.saldoCentavos === 0 ? (
            <p className="texto-secundario">Contrato quitado: não há saldo para novos pagamentos.</p>
          ) : (
            <FormularioPagamento
              acao={registrarPagamentoAction}
              contratoId={contrato.id}
              chaveInicial={chaveInicial}
              hoje={hoje}
            />
          )}
        </section>

        <section className="cartao">
          <h2 className="titulo-secao">Link de consulta</h2>
          <p className="texto-secundario">
            Consulta pública somente leitura. Quem tiver o link pode consultar este contrato sem login.
            Ao regenerar, o código anterior é invalidado imediatamente.
          </p>
          {codigoAtivo ? (
            <p>
              <span className="texto-secundario">Link ativo: </span>
              <Link href={`/consulta/${codigoAtivo}`} className="codigo">/consulta/{codigoAtivo}</Link>
            </p>
          ) : (
            <p className="aviso">Nenhum link de consulta ativo. Regenere para criar um novo código.</p>
          )}
          <FormularioAcao
            acao={regenerarLinkAction}
            rotulo={codigoAtivo ? 'Regenerar link' : 'Gerar link'}
            variante="secundaria"
            confirmacao={codigoAtivo
              ? 'Regenerar o link de consulta? O código atual será invalidado imediatamente e deixará de funcionar.'
              : 'Gerar um novo link de consulta para este contrato?'}
          >
            <input type="hidden" name="contratoId" value={contrato.id} />
          </FormularioAcao>
        </section>
      </div>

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
                  <th scope="col">Registrado em</th>
                  <th scope="col">Chave de idempotência</th>
                  <th scope="col">Situação</th>
                  <th scope="col">Ações</th>
                </tr>
              </thead>
              <tbody>
                {pagamentos.map(pagamento => (
                  <tr key={pagamento.id}>
                    <td>{formatarDataCivil(pagamento.dataPagamento)}</td>
                    <td>{formatarMoeda(pagamento.valorCentavos)}</td>
                    <td>{formatarDataHora(pagamento.registradoEm)}</td>
                    <td><span className="codigo">{pagamento.chaveIdempotencia}</span></td>
                    <td>
                      {pagamento.estornado ? (
                        <>
                          <span className="etiqueta estornado">Estornado</span>
                          {pagamento.estornadoEm ? (
                            <div className="texto-secundario">{formatarDataHora(pagamento.estornadoEm)}</div>
                          ) : null}
                        </>
                      ) : (
                        <span className="etiqueta paga">Não estornado</span>
                      )}
                    </td>
                    <td>
                      {pagamento.estornado ? (
                        <span className="texto-secundario">—</span>
                      ) : (
                        <FormularioAcao
                          acao={estornarPagamentoAction}
                          rotulo="Estornar"
                          variante="perigo"
                          confirmacao="Estornar este pagamento integralmente? O valor retorna ao saldo em aberto e o lançamento permanece no histórico como estornado."
                        >
                          <input type="hidden" name="contratoId" value={contrato.id} />
                          <input type="hidden" name="pagamentoId" value={pagamento.id} />
                        </FormularioAcao>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="cartao">
        <h2 className="titulo-secao">Revisar contrato</h2>
        <p className="aviso">
          Atenção: ao salvar uma revisão, o cronograma de parcelas, as alocações de pagamento e os saldos
          serão recalculados. As condições anteriores ficam registradas no histórico interno.
          {pagamentos.length > 0
            ? ' Já existe pagamento registrado, portanto o devedor não pode ser trocado.'
            : ' A troca de devedor só é permitida antes do primeiro pagamento registrado e invalida o link de consulta atual.'}
        </p>
        <FormularioAcao acao={revisarContratoAction} rotulo="Salvar revisão">
          <input type="hidden" name="contratoId" value={contrato.id} />
          <label>
            Devedor
            {pagamentos.length > 0 ? (
              <>
                <select disabled defaultValue={contrato.devedor.id} aria-describedby="devedor-bloqueado-ajuda">
                  {devedores.map(devedor => (
                    <option key={devedor.id} value={devedor.id}>{devedor.nome}</option>
                  ))}
                </select>
                <span id="devedor-bloqueado-ajuda" className="texto-secundario">
                  O devedor não pode ser trocado após o primeiro pagamento registrado, mesmo que estornado.
                </span>
                <input type="hidden" name="devedorId" value={contrato.devedor.id} />
              </>
            ) : (
              <select name="devedorId" required defaultValue={contrato.devedor.id}>
                {devedores.map(devedor => (
                  <option key={devedor.id} value={devedor.id}>{devedor.nome}</option>
                ))}
              </select>
            )}
          </label>
          <label>
            Item
            <input name="item" type="text" required defaultValue={contrato.item} autoComplete="off" />
          </label>
          <label>
            Valor total (R$)
            <input
              name="valor"
              type="text"
              inputMode="decimal"
              required
              defaultValue={textoMoeda(contrato.termos.totalCentavos)}
              autoComplete="off"
            />
          </label>
          <label>
            Quantidade de parcelas
            <input
              name="quantidadeParcelas"
              type="text"
              inputMode="numeric"
              required
              defaultValue={String(contrato.termos.quantidadeParcelas)}
              autoComplete="off"
            />
          </label>
          <label>
            Primeiro vencimento
            <input
              name="primeiroVencimento"
              type="date"
              required
              defaultValue={contrato.termos.primeiroVencimento}
            />
          </label>
        </FormularioAcao>
      </section>

      <section className="cartao">
        <h2 className="titulo-secao">Histórico de revisões</h2>
        {revisoes.length === 0 ? (
          <p className="texto-secundario">Nenhuma revisão registrada.</p>
        ) : (
          <div className="tabela-wrap">
            <table>
              <caption className="sr-only">Histórico de revisões</caption>
              <thead>
                <tr>
                  <th scope="col">Revisado em</th>
                  <th scope="col">Devedor anterior</th>
                  <th scope="col">Item anterior</th>
                  <th scope="col">Valor anterior</th>
                  <th scope="col">Parcelas anteriores</th>
                  <th scope="col">Primeiro vencimento anterior</th>
                </tr>
              </thead>
              <tbody>
                {revisoes.map(revisao => (
                  <tr key={revisao.id}>
                    <td>{formatarDataHora(revisao.revisadoEm)}</td>
                    <td>{revisao.devedorAnteriorNome}</td>
                    <td>{revisao.itemAnterior}</td>
                    <td>{formatarMoeda(revisao.totalCentavosAnterior)}</td>
                    <td>{revisao.quantidadeParcelasAnterior}</td>
                    <td>{formatarDataCivil(revisao.primeiroVencimentoAnterior)}</td>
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
