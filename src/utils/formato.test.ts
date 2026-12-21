import assert from 'node:assert/strict';
import { test } from 'node:test';
import { centavosDeTexto, formatarMoeda, inteiroDeTexto, textoMoeda } from '@/utils/formato.ts';

test('converte valores em reais para centavos inteiros sem ponto flutuante', () => {
  assert.equal(centavosDeTexto('100'), 10000);
  assert.equal(centavosDeTexto('100,5'), 10050);
  assert.equal(centavosDeTexto('100,50'), 10050);
  assert.equal(centavosDeTexto('100.50'), 10050);
  assert.equal(centavosDeTexto('1.234,56'), 123456);
  assert.equal(centavosDeTexto('1.000'), 100000);
  assert.equal(centavosDeTexto('0,01'), 1);
  assert.equal(centavosDeTexto('999999999999999999999999'), null);
  for (const invalido of ['', 'abc', '-1', '1,234', '1.2.3', '10,00,00', '1e3', '10,005']) {
    assert.equal(centavosDeTexto(invalido), null, invalido);
  }
});

test('converte quantidade de parcelas em inteiro positivo', () => {
  assert.equal(inteiroDeTexto('1'), 1);
  assert.equal(inteiroDeTexto(' 12 '), 12);
  for (const invalido of ['', '0,5', '1.5', '-3', '1e2', 'abc']) {
    assert.equal(inteiroDeTexto(invalido), null, invalido);
  }
});

test('formata centavos de volta para texto de moeda', () => {
  assert.equal(formatarMoeda(33334), 'R$ 333,34');
  assert.equal(formatarMoeda(-1), '-R$ 0,01');
  assert.equal(textoMoeda(100000), '1000,00');
  assert.equal(textoMoeda(1), '0,01');
});
