import { createRootRoute, Outlet } from '@tanstack/react-router';

import { Gate } from '@/features/gate/gate';
import { useThemePreference } from '@/features/settings/theme';
import { UpdatePrompt } from '@/features/shell/update-prompt';
import { Toaster } from '@/ui/toaster';
import { TooltipProvider } from '@/ui/tooltip';

export const Route = createRootRoute({
  component: Root,
});

/** Every page sits behind the gate: setup, unlock, or the vault once it's open. */
function Root() {
  const theme = useThemePreference();
  return (
    <TooltipProvider>
      <Gate>
        <Outlet />
      </Gate>
      <Toaster theme={theme} />
      <UpdatePrompt />
    </TooltipProvider>
  );
}
