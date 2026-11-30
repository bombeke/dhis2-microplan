import { useQuery } from '@tanstack/react-query';
import { fetchSettlementsByIds, fetchSettlementsByNameLocal } from '../lib/settlementsGeoservice';
import type { WeekSettlements } from './useSelectedOrgUnitLayers';
import { cacheMs } from '../lib/environmentSettings';


export interface WeekGeojson {
  week: number;
  geojson: GeoJSON.FeatureCollection;
}

/**
 * For the week-grouped settlements (already filtered by selected user + org
 * unit upstream), search the Settlements_in_Nigeria geoservice by settlement
 * NAME and return the geojson per week, so the map can draw a fill layer with a
 * distinct colour per outreach week.
 *
 * Cached per (week → names) signature for the configured cache time; only runs when there are names.
 */
export function useSettlementGeoservice(weekSettlements: WeekSettlements[] | undefined) {
  // stable signature keyed on name + ward + state, since all three now scope the query
  const signature = (weekSettlements ?? [])
    .map(
      (w) =>
        `${w.week}:${w.settlements
          .map((s) => `${s.registerId ?? ''}~${s.name}~${s.ward}~${s.state}`)
          .sort()
          .join('|')}`
    )
    .join(';');

  return useQuery<WeekGeojson[]>({
    queryKey: ['settlement-geoservice-local', signature],
    enabled: !!weekSettlements && weekSettlements.some((w) => w.settlements.length > 0),
    staleTime: cacheMs(),
    gcTime: cacheMs() * 2,
    queryFn: async () => {
      const results: WeekGeojson[] = [];
      for (const w of weekSettlements ?? []) {
        if (w.settlements.length === 0) continue;

        const features: GeoJSON.Feature[] = [];

        // Settlements chosen on the Create Microplan page carry their register
        // id: one exact lookup, no name matching.
        const withId = w.settlements.filter((s) => s.registerId);
        if (withId.length) {
          const geojson = await fetchSettlementsByIds(withId.map((s) => s.registerId!));
          for (const f of geojson.features) {
            f.properties = { ...(f.properties ?? {}), week: w.week };
          }
          features.push(...geojson.features);
        }

        // The rest are names (typed-in settlements, unresolved imports):
        // group by ward/state so each request is scoped to one admin area.
        const groups = new Map<string, { lga?: string; ward: string; state: string; names: string[] }>();
        for (const s of w.settlements.filter((x) => !x.registerId)) {
          const k = `${s.state.toLowerCase()}|${s.ward.toLowerCase()}`;
          if (!groups.has(k)) groups.set(k, {lga: s.lga, ward: s.ward, state: s.state, names: [] });
          groups.get(k)!.names.push(s.name);
        }

        for (const { ward, state, names } of groups.values()) {
          const geojson = await fetchSettlementsByNameLocal(names, { ward, state });
          for (const f of geojson.features) {
            f.properties = { ...(f.properties ?? {}), week: w.week, ward, state };
          }
          features.push(...geojson.features);
        }

        results.push({ week: w.week, geojson: { type: 'FeatureCollection', features } });
      }
      return results;
    },
  });
}
