// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { fileNameError, removeFile, renameFile } from '@/core/files';

import { FileNameInput } from './file-name-input';

const FILES = {
  'site.pem': { id: 'a', size: 10 },
  'chain.pem': { id: 'b', size: 20 },
};

afterEach(cleanup);

function setup() {
  const onRename = vi.fn<(next: string) => void>();
  const onCancel = vi.fn<() => void>();
  // Dialogs listen for Escape above the app, as this listener does.
  const keydown = vi.fn<(event: KeyboardEvent) => void>();
  document.body.addEventListener('keydown', keydown);
  onTestFinished(() => document.body.removeEventListener('keydown', keydown));
  render(<FileNameInput name="site.pem" files={FILES} onRename={onRename} onCancel={onCancel} />);
  const input = screen.getByLabelText<HTMLInputElement>('New name for site.pem');
  return { input, onRename, onCancel, keydown };
}

describe('FileNameInput', () => {
  it('starts focused on the current name; Enter saves the trimmed name', () => {
    const { input, onRename, keydown } = setup();
    expect(document.activeElement).toBe(input);
    expect(input.value).toBe('site.pem');
    fireEvent.change(input, { target: { value: '  cert.pem ' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onRename).toHaveBeenCalledWith('cert.pem');
    // Enter bubbles but is default-prevented, so the editor's form doesn't submit.
    expect(keydown.mock.calls[0]?.[0].defaultPrevented).toBe(true);
  });

  it('Escape cancels and stops there, so the editor stays open', () => {
    const { input, onRename, onCancel, keydown } = setup();
    fireEvent.change(input, { target: { value: 'other.pem' } });
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(onCancel).toHaveBeenCalledOnce();
    expect(onRename).not.toHaveBeenCalled();
    expect(keydown).not.toHaveBeenCalled();
    fireEvent.blur(input);
    expect(onRename).not.toHaveBeenCalled();
  });

  it('shows the rule an invalid name breaks and keeps editing', () => {
    const { input, onRename } = setup();
    for (const [typed, message] of [
      ['a/b.pem', 'A file name can’t have slashes.'],
      ['CHAIN.pem', 'Another file has this name.'],
      ['  ', 'Give the file a name.'],
    ] as const) {
      fireEvent.change(input, { target: { value: typed } });
      fireEvent.keyDown(input, { key: 'Enter' });
      expect(screen.getByRole('alert').textContent).toBe(message);
    }
    expect(onRename).not.toHaveBeenCalled();
  });

  it('leaving the field saves a valid name, and cancels an invalid one', () => {
    const first = setup();
    fireEvent.change(first.input, { target: { value: 'renamed.pem' } });
    fireEvent.blur(first.input);
    expect(first.onRename).toHaveBeenCalledWith('renamed.pem');
    cleanup();
    const second = setup();
    fireEvent.change(second.input, { target: { value: 'a\\b' } });
    fireEvent.blur(second.input);
    expect(second.onRename).not.toHaveBeenCalled();
    expect(second.onCancel).toHaveBeenCalledOnce();
  });
});

describe('file rules', () => {
  it('a name may keep itself or change its case', () => {
    expect(fileNameError('site.pem', FILES, 'site.pem')).toBeUndefined();
    expect(fileNameError('SITE.pem', FILES, 'site.pem')).toBeUndefined();
    expect(fileNameError('..', FILES)).toBe('Give the file a name.');
  });

  it('a rename keeps the order and moves the file’s env name; removing drops it', () => {
    const env = { '@file:site.pem': 'SITE_CERT', other: 'X' };
    const renamed = renameFile({ files: FILES, env }, 'site.pem', 'cert.pem');
    expect(Object.keys(renamed.files)).toEqual(['cert.pem', 'chain.pem']);
    expect(renamed.env).toEqual({ '@file:cert.pem': 'SITE_CERT', other: 'X' });
    expect(() => renameFile({ files: FILES, env }, 'site.pem', 'chain.pem')).toThrow(
      'Another file has this name.',
    );
    expect(removeFile({ files: FILES, env }, 'site.pem')).toEqual({
      files: { 'chain.pem': FILES['chain.pem'] },
      env: { other: 'X' },
    });
  });
});
