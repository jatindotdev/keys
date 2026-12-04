import type { ReactNode } from 'react';

import { CredentialEditor } from '../credential/editor';
import { HistorySheet } from '../credential/history';
import { NewProjectSheet } from '../projects/new-project';
import { CommandPalette } from './command-palette';
import { PhoneTabs } from './phone-tabs';
import { useShortcuts } from './shortcuts';
import { Sidebar } from './sidebar';
import { UpdatePrompt } from './update-prompt';

/** The open vault: sidebar on a wide screen, a bottom bar on a phone, and the app-wide sheets. */
export function AppShell({ children }: { children: ReactNode }) {
  useShortcuts();
  return (
    <div className="flex h-dvh overflow-hidden">
      <div className="hidden md:flex">
        <Sidebar />
      </div>
      <div className="flex min-w-0 flex-1 flex-col max-md:pb-[calc(var(--keys-phone-tabbar)+env(safe-area-inset-bottom))]">
        {children}
      </div>
      <PhoneTabs />
      <CommandPalette />
      <CredentialEditor />
      <HistorySheet />
      <NewProjectSheet />
      <UpdatePrompt />
    </div>
  );
}
