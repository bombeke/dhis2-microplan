import { useEffect, useRef, useState } from 'react';
import { useDataEngine } from '@dhis2/app-runtime';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  checkLegacyUpgrade,
  markFreshInstall,
  runLegacyUpgrade,
  type UpgradeOutcome,
  type UpgradeProgress,
} from '../lib/legacyMigration';
import type { UserRef } from '../lib/createdPlanStore';

export const LEGACY_UPGRADE_QUERY_KEY = ['legacy-upgrade-check'] as const;

/**
 * The one-time legacy-upload upgrade, for administrators.
 *
 * `check` says whether it is needed (marker not done + legacy uploads present).
 * On a fresh install — no marker, no legacy data — the marker is written as
 * done the first time an administrator opens the app, so the check is settled
 * for good. Non-administrators never run the check: they can't write the
 * marker or the plans.
 */
export function useLegacyUpgrade(me: UserRef | null, isAdmin: boolean) {
  const engine = useDataEngine();
  const qc = useQueryClient();
  const [progress, setProgress] = useState<UpgradeProgress | null>(null);

  const check = useQuery({
    queryKey: LEGACY_UPGRADE_QUERY_KEY,
    enabled: isAdmin && !!me,
    staleTime: Infinity,
    retry: 1,
    queryFn: () => checkLegacyUpgrade(engine as any),
  });

  const marked = useRef(false);
  useEffect(() => {
    if (!me || !check.data?.freshInstall || marked.current) return;
    marked.current = true;
    markFreshInstall(engine as any, me)
      .then(() => qc.invalidateQueries({ queryKey: LEGACY_UPGRADE_QUERY_KEY }))
      .catch(() => {
        // harmless: the check simply runs again next time
        marked.current = false;
      });
  }, [check.data?.freshInstall, me, engine, qc]);

  const run = useMutation<UpgradeOutcome>({
    mutationFn: () => runLegacyUpgrade(engine as any, me!, setProgress),
    onSettled: () => {
      setProgress(null);
      qc.invalidateQueries({ queryKey: LEGACY_UPGRADE_QUERY_KEY });
      qc.invalidateQueries({ queryKey: ['created-plan-index'] });
      qc.invalidateQueries({ queryKey: ['created-plan'] });
    },
  });

  return { check, run, progress };
}
