import React from 'react';
import { DataProvider } from '@dhis2/app-runtime';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { CssReset, CssVariables } from '@dhis2/ui';
import { AppShell } from './pages/AppShell';
import { onEnvironmentChange } from './lib/environmentSettings';
import { SETTINGS_QUERY_KEY } from './hooks/useMicroplanSettings';
import { LEGACY_UPGRADE_QUERY_KEY } from './hooks/useLegacyUpgrade';
import './styles.css';

/**
 * Root. @dhis2/app-runtime's DataProvider injects auth + base URL from the
 * d2 manifest at runtime, so no credentials live in code. React Query owns
 * server-state caching; Zustand owns ephemeral UI state.
 */
const queryClient = new QueryClient({
  defaultOptions: {
    queries: { refetchOnWindowFocus: false, retry: 1, staleTime: 60_000 },
  },
});

/**
 * Queries whose results don't depend on the environment settings: the
 * settings key itself, the user's permissions, and the microplans saved in the
 * dataStore. Refetching an open plan could also disturb the grid being edited.
 */
const ENVIRONMENT_INDEPENDENT = new Set<unknown>([
  SETTINGS_QUERY_KEY[0],
  'me',
  'created-plan-index',
  'created-plan',
  LEGACY_UPGRADE_QUERY_KEY[0],
]);

/**
 * When the environment changes (saved here, or picked up from a refetch of a
 * change saved elsewhere), everything fetched with the old service URLs,
 * field names and limits is dropped. `resetQueries` rather than
 * `invalidateQueries`: an invalidated query keeps showing its old result
 * until the refetch lands, and if the new service fails, it keeps showing it
 * for good. Active queries refetch straight away; the rest on their next use.
 */
onEnvironmentChange(() => {
  void queryClient.resetQueries({
    predicate: (q) => !ENVIRONMENT_INDEPENDENT.has(q.queryKey[0]),
  });
});

const App: React.FC = () => (
  <DataProvider>
    <QueryClientProvider client={queryClient}>
      <CssReset />
      <CssVariables colors spacers theme />
      <AppShell />
    </QueryClientProvider>
  </DataProvider>
);

export default App;
