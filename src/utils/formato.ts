export function formatarMoeda(centavos: number): string {
  const negativo = centavos < 0;
  const absoluto = Math.abs(centavos);
  const reais = Math.floor(absoluto / 100)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  const centavosTexto = String(absoluto % 100).padStart(2, '0');
  return `${negativo ? '-' : ''}R$ ${reais},${centavosTexto}`;
}

export function textoMoeda(centavos: number): string {
  const absoluto = Math.abs(centavos);
  const reais = Math.floor(absoluto / 100).toString();
  const centavosTexto = String(absoluto % 100).padStart(2, '0');
  return `${centavos < 0 ? '-' : ''}${reais},${centavosTexto}`;
}

export function centavosDeTexto(entrada: string): number | null {
  if (typeof entrada !== 'string') return null;
  let texto = entrada.trim();
  if (!texto) return null;
  if (/^\d{1,3}(\.\d{3})+(,\d{1,2})?$/.test(texto)) {
    texto = texto.replace(/\./g, '').replace(',', '.');
  } else if (/^\d+(,\d{1,2})?$/.test(texto)) {
    texto = texto.replace(',', '.');
  } else if (!/^\d+(\.\d{1,2})?$/.test(texto)) {
    return null;
  }
  const [inteiro, decimal = ''] = texto.split('.');
  const centavos = BigInt(inteiro) * 100n + BigInt(decimal.padEnd(2, '0'));
  if (centavos > BigInt(Number.MAX_SAFE_INTEGER)) return null;
  return Number(centavos);
}

export function inteiroDeTexto(entrada: string): number | null {
  if (typeof entrada !== 'string') return null;
  const texto = entrada.trim();
  if (!/^\d+$/.test(texto)) return null;
  const numero = Number(texto);
  return Number.isSafeInteger(numero) ? numero : null;
}

export function formatarDataCivil(data: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(data)) return data;
  return `${data.slice(8, 10)}/${data.slice(5, 7)}/${data.slice(0, 4)}`;
}

export function formatarDataHora(iso: string): string {
  return new Intl.DateTimeFormat('pt-BR', {
    timeZone: 'America/Sao_Paulo',
    dateStyle: 'short',
    timeStyle: 'short',
  }).format(new Date(iso));
}

export function classeEstado(estado: string): string {
  return estado.toLowerCase().replace(/\s+/g, '-');
}
