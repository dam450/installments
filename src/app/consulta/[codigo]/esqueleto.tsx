export function EsqueletoConsulta() {
  return (
    <div role="status" aria-live="polite">
      <p className="sr-only">Carregando consulta de contrato…</p>
      <noscript>
        <p className="texto-secundario">Ative o JavaScript para visualizar a consulta.</p>
      </noscript>
      <section className="cartao" aria-hidden="true">
        <div className="esqueleto-cabecalho">
          <div className="esqueleto-linhas">
            <span className="esqueleto esqueleto-titulo" />
            <span className="esqueleto esqueleto-texto" />
          </div>
          <span className="esqueleto esqueleto-etiqueta" />
        </div>
        <div className="indicadores">
          {[0, 1, 2, 3].map(indice => (
            <div className="indicador" key={indice}>
              <span className="esqueleto esqueleto-texto" />
              <span className="esqueleto esqueleto-valor" />
            </div>
          ))}
        </div>
      </section>
      {[0, 1].map(cartao => (
        <section className="cartao" aria-hidden="true" key={cartao}>
          <span className="esqueleto esqueleto-titulo esqueleto-titulo-secao" />
          <div className="esqueleto-linhas">
            {[0, 1, 2, 3].map(linha => (
              <span className="esqueleto esqueleto-linha" key={linha} />
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}
