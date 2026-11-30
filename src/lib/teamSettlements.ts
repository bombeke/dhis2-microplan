import type { TeamPlan } from '../types';
import type { WeekSettlements } from '../hooks/useSelectedOrgUnitLayers';
import type { Settlement } from '../types';
import type { CreatedPlan, OrgUnitRef, PlanRow } from './createdPlanStore';
import { fold } from './settlementCatalog';

/**
 * Extract the settlement name from a team's `visits` map key.
 *
 * A visit KEY is either a resolved settlement id, or an unresolved
 * `name:<settlement name>` key produced at ingest time (see ingest.ts:
 * `name:${norm(name)}`). Per the issue, the encoded form is
 *   name:ward1 ward2:[weekNo]
 * i.e. the whole text after `name:` is a SINGLE settlement name (it may contain
 * spaces — it came from one spreadsheet cell), optionally followed by a
 * `:weekNo` suffix. So we take the full remaining text as one name and strip a
 * trailing `:<digits>` week marker if present. We do NOT split on spaces, which
 * would wrongly fragment multi-word names like "layin amadi dakuma" into
 * unrelated tokens the geoservice can't match.
 *
 * Returns an array (0 or 1 name) to keep the caller's flat-map ergonomic.
 */

const NAME_PREFIX = 'name:';

/**
 * Extract the settlement name encoded by a single legacy visit key. Still used
 * by the one-time upgrade to read legacy uploads (legacyMigration.ts).
 */
export function settlementNamesFromVisitKey(
  key: string,
  settlementById?: Map<string, Settlement>
): string[] {
  if (key.startsWith(NAME_PREFIX)) {
    let text = key.slice(NAME_PREFIX.length).trim();
    // strip a trailing week marker: "...:[4]", "...:4", "...:[1,2]"
    text = text.replace(/:\s*\[?\d+(?:\s*,\s*\d+)*\]?\s*$/, '').trim();
    // strip a dangling trailing colon left by malformed keys ("name:layin:")
    text = text.replace(/:\s*$/, '').trim();
    return text ? [text] : [];
  }
  // resolved id → use the settlement's display name if we have it
  const s = settlementById?.get(key);
  return s ? [s.name] : [];
}

/**
 * @deprecated Legacy uploaded-microplan structure (`TeamPlan`). The map now
 * reads Create Microplan plans through `weekSettlementsFromPlans`. Kept only
 * for the one-time upgrade (legacyMigration.ts).
 *
 * Build week-grouped settlement names for the given team plans (optionally
 * restricted to a single team code). Returns the same WeekSettlements shape the
 * geoservice hook consumes, but with lightweight name-only Settlement stubs.
 */
export function weekSettlementsFromTeamPlans(
  teamPlans: TeamPlan[],
  opts?: { teamCode?: string | null; settlementById?: Map<string, Settlement> }
): WeekSettlements[] {
  const wantCode = opts?.teamCode?.toLowerCase();
  const plans = wantCode
    ? teamPlans.filter((p) => p.teamCode?.toLowerCase() === wantCode)
    : teamPlans;

  // week -> set of settlement names (dedup, case-insensitive)
  const weekMap = new Map<number,Map<string, { name: string; ward: string; state: string, lga?: string }>>();

  for (const plan of plans) {
    for (const [key, weeks] of Object.entries(plan.visits)) {
      const names = settlementNamesFromVisitKey(key, opts?.settlementById);
      for (const week of weeks) {
        if (!weekMap.has(week)) weekMap.set(week, new Map());
        const bucket = weekMap.get(week)!;
        for (const name of names) bucket.set(name.toLowerCase(), {
          name,
          ward: plan.ward ?? '',
          state: plan.state ?? '',
          lga: plan.lga ?? '',
        });
      }
    }
  }

  return [...weekMap.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([week, bucket]) => ({
      week,
      settlements: [...bucket.values()].map(
        ({name, ward, state, lga}): Settlement => ({
          id: `team:${week}:${name.toLowerCase()}`,
          name,
          ward,
          state,
          lga,
          source: 'upload' as any,
          geometry: { type: 'Polygon', coordinates: [] },
          centroid: [0, 0],
        })
      ),
    }));
}


/* ---- Create Microplan structure ---------------------------------------------------- */

/** DHIS2 "kn Dala Ward" → "Dala"; "kn Kano State" → "Kano" — the register's spelling. */
const bareName = (s: string) =>
  s
    .trim()
    .replace(/^[a-z]{2}\s+/, '')
    .replace(/\s+(ward|state|local government area|lga)$/i, '')
    .trim();

/** Does this row belong to the team (username)? Imported rows also match on their sheet team code. */
export const rowMatchesTeam = (r: PlanRow, username: string) => {
  const u = username.toLowerCase();
  // the stored team code first; older rows only have the user, imported
  // unassigned rows only the sheet's code
  return (
    r.teamCode?.toLowerCase() === u ||
    r.user?.username?.toLowerCase() === u ||
    (!r.user && r.origin?.teamCode?.toLowerCase() === u)
  );
};

/**
 * Week-grouped settlements of Create Microplan plans, for the map.
 *
 * Each plan column becomes one bucket, numbered by its position (week 1..5 of
 * a monthly plan, month 1..12 of a quarterly or yearly one) and labelled with
 * the column's label. Settlements chosen from the register keep their id, so
 * the map can look them up exactly; typed-in or unresolved ones (`name:` ids)
 * are looked up by name within their ward and state — the sheet's text for an
 * imported row, otherwise the facility's ancestors at the configured levels.
 */
export function weekSettlementsFromPlans(
  plans: CreatedPlan[],
  opts: { username?: string | null; levels: { stateLevel: number; lgaLevel: number; wardLevel: number } }
): WeekSettlements[] {
  const buckets = new Map<number, { label: string; items: Map<string, Settlement> }>();
  const at = (anc: OrgUnitRef[], level: number) => anc.find((a) => a.level === level)?.name ?? '';

  for (const plan of plans) {
    const rows = opts.username ? plan.rows.filter((r) => rowMatchesTeam(r, opts.username!)) : plan.rows;
    plan.columns.forEach((col, i) => {
      const week = i + 1;
      for (const r of rows) {
        const items = r.cells[col.key] ?? [];
        if (!items.length) continue;
        const ward = r.origin?.ward || bareName(at(r.ancestors, opts.levels.wardLevel) || r.ancestors[r.ancestors.length - 1]?.name || '');
        const state = r.origin?.state || bareName(at(r.ancestors, opts.levels.stateLevel));
        const lga = r.origin?.lga || bareName(at(r.ancestors, opts.levels.lgaLevel));
        let b = buckets.get(week);
        if (!b) buckets.set(week, (b = { label: col.label, items: new Map() }));
        for (const it of items) {
          const registerId = it.id.startsWith('name:') ? undefined : it.id;
          const key = registerId ? `id:${registerId}` : `name:${fold(it.name)}|${fold(ward)}`;
          if (b.items.has(key)) continue;
          b.items.set(key, {
            id: `plan:${week}:${key}`,
            name: it.name,
            ward,
            state,
            lga,
            ...(registerId ? { registerId } : {}),
            source: 'upload' as any,
            geometry: { type: 'Polygon', coordinates: [] },
            centroid: [0, 0],
          });
        }
      }
    });
  }

  return [...buckets.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([week, b]) => ({ week, label: b.label, settlements: [...b.items.values()] }));
}
