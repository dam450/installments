'use server';

import { randomUUID } from 'node:crypto';
import { headers } from 'next/headers';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { centavosDeTexto, formatarMoeda, inteiroDeTexto } from '../formato.ts';
import type { EstadoAcao } from '../_componentes/estado-acao.ts';
import {
  ErroNaoAutenticado,
  criarContratoPainel,
  criarDevedorPainel,
  estornarPagamentoPainel,
  exigirSessao,
  regenerarLinkPainel,
  registrarPagamentoPainel,
  revisarContratoPainel,
} from '../../server/painel/escritas.ts';
import { contextoPainel, dataCivilSaoPaulo, obterAuth } from '../../server/runtime.ts';
import { lerDataCivil } from '../../domain/contratos/calculo.ts';
import { ErroDominio } from '../../server/erros.ts';

function campo(formData: FormData, nome: string): string {
  const valor = formData.get(nome);
  return typeof valor === 'string' ? valor : '';
}

function tratarErro(erro: unknown): Exclude<EstadoAcao, null> {
  if (erro instanceof ErroNaoAutenticado) redirect('/login');
  if (erro instanceof RangeError || erro instanceof ErroDominio) return { erro: erro.message };
  return { erro: 'Não foi possível concluir a operação.' };
}

function dataValida(data: string): boolean {
  try {
    lerDataCivil(data);
    return true;
  } catch {
    return false;
  }
}

export async function criarDevedorAction(_anterior: EstadoAcao, formData: FormData): Promise<EstadoAcao> {
  const contexto = contextoPainel(await headers());
  try {
    await exigirSessao(contexto);
    const nome = campo(formData, 'nome').trim();
    if (!nome) return { erro: 'Informe o nome do devedor.' };
    const devedor = await criarDevedorPainel(contexto, nome);
    revalidatePath('/painel');
    return { sucesso: `Devedor "${devedor.nome}" cadastrado.` };
  } catch (erro) {
    return tratarErro(erro);
  }
}

export async function criarContratoAction(_anterior: EstadoAcao, formData: FormData): Promise<EstadoAcao> {
  const contexto = contextoPainel(await headers());
  let contratoId: string;
  try {
    await exigirSessao(contexto);
    const devedorId = campo(formData, 'devedorId');
    const item = campo(formData, 'item').trim();
    const totalCentavos = centavosDeTexto(campo(formData, 'valor'));
    const quantidadeParcelas = inteiroDeTexto(campo(formData, 'quantidadeParcelas'));
    const primeiroVencimento = campo(formData, 'primeiroVencimento');
    if (!devedorId) return { erro: 'Selecione um devedor.' };
    if (!item) return { erro: 'Informe o item.' };
    if (totalCentavos === null || totalCentavos <= 0) {
      return { erro: 'Informe um valor total positivo, por exemplo 1200,00.' };
    }
    if (quantidadeParcelas === null || quantidadeParcelas <= 0) {
      return { erro: 'Informe uma quantidade inteira de parcelas maior que zero.' };
    }
    if (!dataValida(primeiroVencimento)) return { erro: 'Informe o primeiro vencimento.' };
    const contrato = await criarContratoPainel(contexto, {
      devedorId,
      item,
      termos: { totalCentavos, quantidadeParcelas, primeiroVencimento },
    }, dataCivilSaoPaulo());
    contratoId = contrato.id;
  } catch (erro) {
    return tratarErro(erro);
  }
  revalidatePath('/painel');
  redirect(`/painel/contratos/${contratoId}`);
}

export async function revisarContratoAction(_anterior: EstadoAcao, formData: FormData): Promise<EstadoAcao> {
  const contexto = contextoPainel(await headers());
  try {
    await exigirSessao(contexto);
    const contratoId = campo(formData, 'contratoId');
    const devedorId = campo(formData, 'devedorId');
    const item = campo(formData, 'item').trim();
    const totalCentavos = centavosDeTexto(campo(formData, 'valor'));
    const quantidadeParcelas = inteiroDeTexto(campo(formData, 'quantidadeParcelas'));
    const primeiroVencimento = campo(formData, 'primeiroVencimento');
    if (!devedorId) return { erro: 'Selecione um devedor.' };
    if (!item) return { erro: 'Informe o item.' };
    if (totalCentavos === null || totalCentavos <= 0) {
      return { erro: 'Informe um valor total positivo, por exemplo 1200,00.' };
    }
    if (quantidadeParcelas === null || quantidadeParcelas <= 0) {
      return { erro: 'Informe uma quantidade inteira de parcelas maior que zero.' };
    }
    if (!dataValida(primeiroVencimento)) return { erro: 'Informe o primeiro vencimento.' };
    await revisarContratoPainel(contexto, contratoId, {
      devedorId,
      item,
      termos: { totalCentavos, quantidadeParcelas, primeiroVencimento },
    }, dataCivilSaoPaulo());
    revalidatePath('/painel');
    revalidatePath(`/painel/contratos/${contratoId}`);
    return { sucesso: 'Revisão registrada e cronograma recalculado.' };
  } catch (erro) {
    return tratarErro(erro);
  }
}

export async function registrarPagamentoAction(_anterior: EstadoAcao, formData: FormData): Promise<EstadoAcao> {
  const contexto = contextoPainel(await headers());
  try {
    await exigirSessao(contexto);
    const contratoId = campo(formData, 'contratoId');
    const valorCentavos = centavosDeTexto(campo(formData, 'valor'));
    const dataPagamento = campo(formData, 'dataPagamento');
    const chaveIdempotencia = campo(formData, 'chaveIdempotencia').trim();
    if (valorCentavos === null || valorCentavos <= 0) {
      return { erro: 'Informe um valor de pagamento positivo, por exemplo 250,00.', campo: 'valor' };
    }
    if (!dataValida(dataPagamento)) return { erro: 'Informe a data do pagamento.', campo: 'dataPagamento' };
    if (!chaveIdempotencia) {
      return { erro: 'Envio sem chave de idempotência; recarregue a página e tente novamente.' };
    }
    const pagamento = await registrarPagamentoPainel(contexto, contratoId, {
      valorCentavos,
      dataPagamento,
      chaveIdempotencia,
    }, dataCivilSaoPaulo());
    revalidatePath('/painel');
    revalidatePath(`/painel/contratos/${contratoId}`);
    return {
      sucesso: `Pagamento de ${formatarMoeda(pagamento.valorCentavos)} registrado.`,
      novaChaveIdempotencia: randomUUID(),
    };
  } catch (erro) {
    const tratado = tratarErro(erro);
    const campo = tratado.erro === 'Data do pagamento não pode ser futura'
      ? 'dataPagamento' as const
      : tratado.erro === 'Valor do pagamento excede o saldo do contrato'
        || tratado.erro === 'Valor do pagamento deve ser um inteiro positivo em centavos'
        ? 'valor' as const
        : undefined;
    return { ...tratado, ...(campo ? { campo } : {}), novaChaveIdempotencia: randomUUID() };
  }
}

export async function estornarPagamentoAction(_anterior: EstadoAcao, formData: FormData): Promise<EstadoAcao> {
  const contexto = contextoPainel(await headers());
  try {
    await exigirSessao(contexto);
    const contratoId = campo(formData, 'contratoId');
    const pagamentoId = campo(formData, 'pagamentoId');
    if (!pagamentoId) return { erro: 'Pagamento não informado.' };
    await estornarPagamentoPainel(contexto, contratoId, pagamentoId, dataCivilSaoPaulo());
    revalidatePath('/painel');
    revalidatePath(`/painel/contratos/${contratoId}`);
    return { sucesso: 'Pagamento estornado integralmente; o lançamento permanece no histórico.' };
  } catch (erro) {
    return tratarErro(erro);
  }
}

export async function regenerarLinkAction(_anterior: EstadoAcao, formData: FormData): Promise<EstadoAcao> {
  const contexto = contextoPainel(await headers());
  try {
    await exigirSessao(contexto);
    const contratoId = campo(formData, 'contratoId');
    const resultado = await regenerarLinkPainel(contexto, contratoId);
    revalidatePath('/painel');
    revalidatePath(`/painel/contratos/${contratoId}`);
    return {
      sucesso: resultado.substituiuCodigo
        ? 'Novo link gerado. O código anterior foi invalidado.'
        : 'Link de consulta gerado.',
    };
  } catch (erro) {
    return tratarErro(erro);
  }
}

export async function sairAction(_anterior: EstadoAcao, _formData: FormData): Promise<EstadoAcao> {
  try {
    await obterAuth().api.signOut({ headers: await headers() });
  } catch {
    return { erro: 'Não foi possível encerrar a sessão. Tente novamente.' };
  }
  redirect('/login');
}
