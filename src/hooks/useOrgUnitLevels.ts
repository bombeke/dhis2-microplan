import { useDataEngine } from '@dhis2/app-runtime';
import { useQuery } from '@tanstack/react-query';
import { cacheMs } from '../lib/environmentSettings';

/**
 * Fetches organisationUnitLevels (level number + name, e.g. 3 → "LGA") so the
 * FilterMap can show levels as "Name (Level N)" instead of a bare number.
 * Cached for 10 minutes.
 */

export interface OrgUnitLevel {
  level: number;
  name: string;
  id: string;
}

export function useOrgUnitLevels() {
  const engine = useDataEngine();
  return useQuery<OrgUnitLevel[]>({
    queryKey: ['ou-levels'],
    staleTime: cacheMs(),
    gcTime: cacheMs() * 2,
    refetchOnWindowFocus: false,
    queryFn: async () => {
      const data: any = await engine.query({
        levels: {
          resource: 'organisationUnitLevels',
          params: {
            fields: 'id,level,displayName~rename(name)',
            order: 'level:asc',
            paging: 'false',
          },
        },
      });
      return (data.levels.organisationUnitLevels ?? []).map((l: any) => ({
        level: l.level,
        name: l.name ?? `Level ${l.level}`,
        id: l.id
      }));
    },
  });
}
