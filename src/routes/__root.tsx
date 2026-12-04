import { createRootRoute, Outlet } from '@tanstack/react-router';

import { Gate } from '@/features/gate/gate';
import { Toaster } from '@/ui/toaster';
import { TooltipProvider } from '@/ui/tooltip';

export const Route = createRootRoute({
  component: Root,
});

/** Every page sits behind the gate: setup, unlock, or the vault once it's open. */
function Root() {
  return (
    <TooltipProvider>
      <Gate>
        <Outlet />
      </Gate>
      <Toaster />
    </TooltipProvider>
  );
}
