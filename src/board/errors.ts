/**
 * The board refuses to render rather than render something a buyer could act on wrongly.
 *
 * There is exactly one failure it can have — it was handed captures it cannot project into a
 * single morning's grid — and it is thrown, not patched over with an empty screen.
 */
export class BoardError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BoardError';
  }
}
