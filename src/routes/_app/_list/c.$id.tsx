import { createFileRoute } from '@tanstack/react-router';

import { CredentialDetail } from '@/features/credential/detail';

export const Route = createFileRoute('/_app/_list/c/$id')({
  component: function CredentialRoute() {
    const { id } = Route.useParams();
    return <CredentialDetail id={id} />;
  },
});
