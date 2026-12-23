const origemPadrao = 'http://localhost:3000';

export function origemPublicaMetadata(valor: string | undefined): URL {
  const texto = valor?.trim();
  if (texto) {
    try {
      const url = new URL(texto);
      if (
        (url.protocol === 'http:' || url.protocol === 'https:') &&
        !url.username &&
        !url.password &&
        !url.search &&
        !url.hash &&
        (url.pathname === '/' || url.pathname === '')
      ) {
        return new URL(url.origin);
      }
    } catch {
      // Configuração inválida não pode derrubar a consulta pública; usa a origem padrão.
    }
  }
  return new URL(origemPadrao);
}
