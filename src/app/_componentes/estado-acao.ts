export type EstadoAcao = {
  erro?: string;
  campo?: 'valor' | 'dataPagamento';
  sucesso?: string;
  codigo?: string;
  novaChaveIdempotencia?: string;
} | null;
