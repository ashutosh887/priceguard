/**
 * Terminal output, kept as terminal output.
 *
 * The commands on `/cli` are shown as the bytes they actually printed, colour included: the
 * `quiet` / `FIRED` pair from `watch:once` is the whole argument of this project, and on a real
 * terminal it is green beside red. Re-typing that into markup by hand would turn the output
 * into a claim about the output, so the transcripts are committed with their escape sequences
 * intact and this translates SGR codes into spans that read from the same tokens as the rest
 * of the site.
 *
 * Only the codes the repo's own CLIs emit are handled — bold, dim, and four colours. Anything
 * else is dropped rather than guessed at. Bright black (SGR 90) is dim's own class rather than a
 * fifth colour: it used to name a class the stylesheet did not define, which nothing emitted and
 * so nothing caught.
 */

import { escapeHtml } from './html.js';

/** ESC `[` params `m`. The capture keeps the parameters so state survives the split. */
const SGR = /\u001b\[([0-9;]*)m/;

const COLOR_CLASS: Readonly<Record<string, string>> = {
  '31': 'a-red',
  '32': 'a-green',
  '33': 'a-amber',
  '36': 'a-cyan',
  '90': 'a-d',
};

export function ansiToHtml(text: string): string {
  // One capture group, so `split` yields [text, params, text, params, …].
  const parts = text.split(new RegExp(SGR.source, 'g'));
  let bold = false;
  let dim = false;
  let color = '';
  let out = '';

  parts.forEach((part, index) => {
    if (index % 2 === 1) {
      for (const code of part.split(';')) {
        if (code === '' || code === '0') {
          bold = false;
          dim = false;
          color = '';
        } else if (code === '1') {
          bold = true;
        } else if (code === '2') {
          dim = true;
        } else if (code === '22') {
          bold = false;
          dim = false;
        } else if (code === '39') {
          color = '';
        } else if (COLOR_CLASS[code] !== undefined) {
          color = COLOR_CLASS[code] ?? '';
        }
      }
      return;
    }

    if (part === '') return;
    const classes = [bold ? 'a-b' : '', dim ? 'a-d' : '', color].filter((name) => name !== '');
    const body = escapeHtml(part);
    out += classes.length === 0 ? body : `<span class="${classes.join(' ')}">${body}</span>`;
  });

  return out;
}

/** Every escape sequence removed — for length checks and for the plain-text fallbacks. */
export function stripAnsi(text: string): string {
  return text.replace(new RegExp(SGR.source, 'g'), '');
}
