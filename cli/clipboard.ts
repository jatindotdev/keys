import { spawn } from 'node:child_process';

/** The Mac clipboard through `pbcopy` and `pbpaste`. Values go through a pipe, never argv. */
export interface Clipboard {
  write(text: string): Promise<void>;
  read(): Promise<string>;
}

function pipe(command: string, input?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, [], { stdio: ['pipe', 'pipe', 'ignore'] });
    let out = '';
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => (out += chunk));
    child.on('error', reject);
    child.on('close', (code) =>
      code === 0 ? resolve(out) : reject(new Error(`${command} failed.`)),
    );
    child.stdin.end(input);
  });
}

export const macClipboard: Clipboard = {
  async write(text) {
    await pipe('pbcopy', text);
  },
  read() {
    return pipe('pbpaste');
  },
};
