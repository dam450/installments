import assert from 'node:assert/strict';
import { test } from 'node:test';
import { projetarContrato } from './calculo.ts';

const termos = { totalCentavos: 10000, quantidadeParcelas: 3, primeiroVencimento: '2028-01-31' };
const projetar = (alteracoes = {}, pago = 0, referencia = '2028-01-01') =>
  projetarContrato({ ...termos, ...alteracoes }, pago, referencia);

test('distribui os centavos restantes nas últimas parcelas', () => {
  assert.deepEqual(projetar().parcelas.map(p => [p.numero, p.valorCentavos]), [[1, 3333], [2, 3333], [3, 3334]]);
  assert.deepEqual(projetar({ totalCentavos: 8 }).parcelas.map(p => p.valorCentavos), [2, 3, 3]);
});

test('preserva o dia âncora após fevereiro bissexto', () => {
  assert.deepEqual(projetar().parcelas.map(p => p.vencimento), ['2028-01-31', '2028-02-29', '2028-03-31']);
});

test('aloca pagamentos antecipados e parciais em FIFO', () => {
  const resultado = projetar({ totalCentavos: 9000 }, 5000);
  assert.deepEqual(resultado.parcelas.map(p => [p.pagoCentavos, p.saldoCentavos, p.estado]), [
    [3000, 0, 'Paga'], [2000, 1000, 'Parcial'], [0, 3000, 'Em aberto'],
  ]);
  const { parcelas, ...resumo } = resultado;
  assert.deepEqual(resumo, { totalCentavos: 9000, totalPagoCentavos: 5000, saldoCentavos: 4000, estado: 'Em andamento' });
});

test('só atrasa após o vencimento e mantém o valor pago', () => {
  const noVencimento = projetar({ totalCentavos: 9000 }, 5000, '2028-02-29');
  const depois = projetar({ totalCentavos: 9000 }, 5000, '2028-03-01');
  assert.equal(noVencimento.parcelas[1].estado, 'Parcial');
  assert.deepEqual(depois.parcelas[1], { numero: 2, vencimento: '2028-02-29', valorCentavos: 3000, pagoCentavos: 2000, saldoCentavos: 1000, estado: 'Atrasada' });
  assert.equal(depois.parcelas[0].estado, 'Paga');
  for (const [dia, estado] of [['2028-01-30', 'Em aberto'], ['2028-01-31', 'Em aberto'], ['2028-02-01', 'Atrasada']]) {
    assert.equal(projetar({}, 0, dia).parcelas[0].estado, estado);
  }
});

test('quita somente quando o saldo zera', () => {
  assert.equal(projetar({}, 9999).estado, 'Em andamento');
  const quitado = projetar({}, 10000, '2029-01-01');
  assert.equal(quitado.estado, 'Quitado');
  assert.equal(quitado.saldoCentavos, 0);
  assert.deepEqual(quitado.parcelas.map(p => p.estado), ['Paga', 'Paga', 'Paga']);
});

test('rejeita valores inválidos e parcelas de zero centavos', () => {
  for (const totalCentavos of [0, -1, 1.5, Infinity, Number.MAX_SAFE_INTEGER + 1, 2]) {
    assert.throws(() => projetar({ totalCentavos }), RangeError);
  }
  for (const quantidadeParcelas of [0, -1, 1.5, NaN, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => projetar({ quantidadeParcelas }), RangeError);
  }
  for (const pago of [-1, 1.5, NaN, 10001, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => projetar({}, pago), RangeError);
  }
});

test('rejeita datas civis inválidas', () => {
  for (const dia of ['1900-02-29', '2028-04-31', '2028-00-01', '0000-01-01', '2028-2-01', '2028-02-01\n']) {
    assert.throws(() => projetar({ primeiroVencimento: dia }), RangeError);
    assert.throws(() => projetar({}, 0, dia), RangeError);
  }
  assert.throws(() => projetar({ primeiroVencimento: '9999-12-01' }), RangeError);
});

test('mantém a soma exata no limite dos inteiros seguros', () => {
  const total = Number.MAX_SAFE_INTEGER;
  const resultado = projetar({ totalCentavos: total }, total - 1);
  assert.deepEqual(resultado.parcelas.map(p => p.valorCentavos), [3002399751580330, 3002399751580330, 3002399751580331]);
  assert.deepEqual(resultado.parcelas.map(p => p.saldoCentavos), [0, 0, 1]);
  assert.equal(resultado.saldoCentavos, 1);
});
