import { openSync } from 'node:fs';
import { ReadStream } from 'node:tty';

/**
 * Questions asked on the terminal itself (`/dev/tty`), so stdin stays free for a
 * piped value or token. Hidden answers aren't echoed.
 */
export interface Prompter {
  ask(question: string, options?: { hidden?: boolean }): Promise<string>;
}

const CTRL_C = '\u0003';
const CTRL_D = '\u0004';
const BACKSPACE = new Set(['\u007f', '\b']);

export const terminalPrompter: Prompter = {
  ask(question, { hidden = false } = {}) {
    let fd: number;
    try {
      fd = openSync('/dev/tty', 'r+');
    } catch {
      return Promise.reject(new Error('No terminal to ask on.'));
    }
    const input = new ReadStream(fd);
    process.stderr.write(question);
    return new Promise((resolve, reject) => {
      let answer = '';
      input.setRawMode(true);
      input.setEncoding('utf8');
      const done = (error?: Error) => {
        input.setRawMode(false);
        input.destroy();
        process.stderr.write('\n');
        if (error) reject(error);
        else resolve(answer);
      };
      input.on('data', (chunk: string) => {
        for (const ch of chunk) {
          if (ch === CTRL_C || ch === CTRL_D) return done(new Error('Cancelled.'));
          if (ch === '\r' || ch === '\n') return done();
          if (BACKSPACE.has(ch)) {
            if (answer.length > 0 && !hidden) process.stderr.write('\b \b');
            answer = answer.slice(0, -1);
          } else {
            answer += ch;
            if (!hidden) process.stderr.write(ch);
          }
        }
        return undefined;
      });
    });
  },
};
