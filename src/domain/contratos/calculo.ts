export type TermosContrato = {
  totalCentavos: number;
  quantidadeParcelas: number;
  primeiroVencimento: string;
};

export type ParcelaProjetada = {
  numero: number;
  vencimento: string;
  valorCentavos: number;
  pagoCentavos: number;
  saldoCentavos: number;
  estado: 'Paga' | 'Atrasada' | 'Parcial' | 'Em aberto';
};

export type ContratoProjetado = {
  totalCentavos: number;
  totalPagoCentavos: number;
  saldoCentavos: number;
  estado: 'Quitado' | 'Em andamento';
  parcelas: ParcelaProjetada[];
};

export function diasNoMes(ano: number, mes: number): number {
  if (mes === 2) {
    return ano % 4 === 0 && (ano % 100 !== 0 || ano % 400 === 0) ? 29 : 28;
  }
  return mes === 4 || mes === 6 || mes === 9 || mes === 11 ? 30 : 31;
}

export function lerDataCivil(data: string, campo = 'Data civil') {
  if (typeof data !== 'string' || data.length !== 10 || !/^\d{4}-\d{2}-\d{2}$/.test(data)) {
    throw new RangeError(`${campo} deve estar no formato YYYY-MM-DD`);
  }
  const ano = Number(data.slice(0, 4));
  const mes = Number(data.slice(5, 7));
  const dia = Number(data.slice(8, 10));
  if (ano === 0 || mes < 1 || mes > 12 || dia < 1 || dia > diasNoMes(ano, mes)) {
    throw new RangeError(`${campo} inválida`);
  }
  return { ano, mes, dia };
}

export function projetarContrato(
  termos: TermosContrato,
  totalPagoCentavos: number,
  dataReferencia: string,
): ContratoProjetado {
  const { totalCentavos, quantidadeParcelas, primeiroVencimento } = termos;
  if (!Number.isSafeInteger(totalCentavos) || totalCentavos <= 0) {
    throw new RangeError('Total deve ser um inteiro positivo em centavos');
  }
  if (!Number.isSafeInteger(quantidadeParcelas) || quantidadeParcelas <= 0) {
    throw new RangeError('Quantidade de parcelas deve ser um inteiro positivo');
  }
  if (quantidadeParcelas > totalCentavos) {
    throw new RangeError('Cronograma não pode conter parcelas de zero centavos');
  }
  if (!Number.isSafeInteger(totalPagoCentavos) || totalPagoCentavos < 0 || totalPagoCentavos > totalCentavos) {
    throw new RangeError('Total pago deve ser um inteiro em centavos entre zero e o total do contrato');
  }

  const { ano, mes, dia } = lerDataCivil(primeiroVencimento);
  lerDataCivil(dataReferencia);
  const mesInicial = ano * 12 + mes - 1;
  if (quantidadeParcelas > 10000 * 12 - mesInicial) {
    throw new RangeError('Cronograma ultrapassa o ano 9999');
  }

  const resto = totalCentavos % quantidadeParcelas;
  const base = (totalCentavos - resto) / quantidadeParcelas;
  const parcelas: ParcelaProjetada[] = [];
  let pagoDisponivel = totalPagoCentavos;

  for (let indice = 0; indice < quantidadeParcelas; indice++) {
    const mesAbsoluto = mesInicial + indice;
    const anoParcela = Math.floor(mesAbsoluto / 12);
    const mesParcela = mesAbsoluto % 12 + 1;
    const diaParcela = Math.min(dia, diasNoMes(anoParcela, mesParcela));
    const vencimento = `${String(anoParcela).padStart(4, '0')}-${String(mesParcela).padStart(2, '0')}-${String(diaParcela).padStart(2, '0')}`;
    const valorCentavos = base + (indice >= quantidadeParcelas - resto ? 1 : 0);
    const pagoCentavos = Math.min(pagoDisponivel, valorCentavos);
    pagoDisponivel -= pagoCentavos;
    const saldoCentavos = valorCentavos - pagoCentavos;
    const estado = saldoCentavos === 0 ? 'Paga'
      : dataReferencia > vencimento ? 'Atrasada'
      : pagoCentavos > 0 ? 'Parcial'
      : 'Em aberto';

    parcelas.push({ numero: indice + 1, vencimento, valorCentavos, pagoCentavos, saldoCentavos, estado });
  }

  const saldoCentavos = totalCentavos - totalPagoCentavos;
  return {
    totalCentavos,
    totalPagoCentavos,
    saldoCentavos,
    estado: saldoCentavos === 0 ? 'Quitado' : 'Em andamento',
    parcelas,
  };
}
