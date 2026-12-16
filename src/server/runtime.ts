import type { Pool } from 'pg';
import { criarAuth } from './auth.ts';
import { criarPool } from './db/pool.ts';
import type { AuthPainel, ContextoPainel } from './painel/escritas.ts';

let poolCompartilhado: Pool | undefined;
let authCompartilhada: AuthPainel | undefined;

export function obterPool(): Pool {
  poolCompartilhado ??= criarPool();
  return poolCompartilhado;
}

export function obterAuth(): AuthPainel {
  authCompartilhada ??= criarAuth(obterPool());
  return authCompartilhada;
}

export function contextoPainel(headers: Headers): ContextoPainel {
  return { pool: obterPool(), auth: obterAuth(), headers };
}

export function sessaoAtual(headers: Headers) {
  return obterAuth().api.getSession({ headers });
}

export function dataCivilSaoPaulo(agora = new Date()): string {
  const partes = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(agora);
  const obter = (tipo: Intl.DateTimeFormatPartTypes) => partes.find(parte => parte.type === tipo)?.value ?? '';
  return `${obter('year')}-${obter('month')}-${obter('day')}`;
}
