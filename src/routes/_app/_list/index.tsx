import { createFileRoute } from '@tanstack/react-router';

import { NoSelection } from '@/features/credential/no-selection';

export const Route = createFileRoute('/_app/_list/')({
  component: NoSelection,
});
