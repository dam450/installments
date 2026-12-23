import assert from 'node:assert/strict';
import { test } from 'node:test';
import { origemPublicaMetadata } from './origem-publica.ts';

test('usa a URL pública configurada para a metadata', () => {
  assert.equal(origemPublicaMetadata('https://app.exemplo.com.br').href, 'https://app.exemplo.com.br/');
  assert.equal(origemPublicaMetadata('  https://app.exemplo.com.br/  ').href, 'https://app.exemplo.com.br/');
  assert.equal(origemPublicaMetadata('http://localhost:3000').href, 'http://localhost:3000/');
});

test('metadata da consulta não falha com URL pública inválida', () => {
  const casos = [
    undefined,
    '',
    '   ',
    'app.exemplo.com.br',
    'ftp://app.exemplo.com.br',
    'https://usuario:senha@app.exemplo.com.br',
    'https://app.exemplo.com.br/consulta',
    'https://app.exemplo.com.br/?x=1',
    'https://app.exemplo.com.br/#fragmento',
  ];
  for (const valor of casos) {
    assert.equal(origemPublicaMetadata(valor).href, 'http://localhost:3000/', String(valor));
  }
});
