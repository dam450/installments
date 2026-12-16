export class ErroDominio extends Error {
  constructor(mensagem: string) {
    super(mensagem);
    this.name = 'ErroDominio';
  }
}

export class ErroNaoEncontrado extends ErroDominio {
  constructor(mensagem: string) {
    super(mensagem);
    this.name = 'ErroNaoEncontrado';
  }
}

export class ErroConflito extends ErroDominio {
  constructor(mensagem: string) {
    super(mensagem);
    this.name = 'ErroConflito';
  }
}
