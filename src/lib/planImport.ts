import {
  isEditableStatus,
  rowKey,
  type CellItem,
  type CreatedPlan,
  type OrgUnitRef,
  type PlanRow,
  type PlanSource,
  type UserRef,
} from './createdPlanStore';
import { customSettlementId, fetchWardSettlements, fold, wardNameCandidates } from './settlementCatalog';
import { parsePeriod, planColumns, type PlanColumn } from './planSchedule';
import { fetchPlanFacilities, scopeOf, type PlanFacility } from '../hooks/useCreatePlan';
import { splitSettlementCell } from './ingest';
import { retryTransient } from './httpErrors';
import type { MicroplanRow } from '../types';

/**
 * Turning team-based microplan data — a spreadsheet uploaded on the Upload
 * page, or a legacy `plan:<id>` upload converted by the one-time upgrade —
 * into the Create Microplan structure (CreatedPlan / PlanRow).
 *
 * The two structures disagree on almost every axis (see USER_GUIDE §3 and
 * createdPlanStore.ts), so the conversion has to resolve free text to DHIS2
 * objects:
 *
 *   spreadsheet / legacy            Create Microplan
 *   --------------------            ----------------
 *   team code (= username)    →     user  {id, username, name}   (users API)
 *   facility name             →     facility {id, name, level}   (programme's org units under the plan's org unit)
 *   ward / state text         →     facility ancestors
 *   Week 1..5 (position)      →     columns w1..w5 of the period (dated)
 *   settlement name           →     {id, name} from the settlement register
 *
 * Nothing is dropped when a lookup fails. An unknown user leaves the row
 * unassigned; an unknown facility becomes a placeholder facility; an unknown
 * settlement keeps its name with a `name:` id (the same id the grid uses for
 * a settlement typed in by hand). Each imported row also keeps the original
 * text in `origin`, so it can always be traced back to the sheet.
 */

type Engine = { query: (q: unknown) => Promise<any>; mutate: (m: unknown) => Promise<any> };

/** One team × facility of a sheet, with the settlement names per week (1-based). */
export interface ImportTeam {
  teamCode: string;
  facilityName: string;
  ward: string;
  lga?: string;
  state: string;
  weeks: Map<number, string[]>;
  /** names listed without any week */
  unscheduled: string[];
}

/* ---- sources → ImportTeam ----------------------------------------------------- */

const uniq = (xs: string[]) => {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const x of xs) {
    const k = fold(x);
    if (!k || seen.has(k)) continue;
    seen.add(k);
    out.push(x.trim());
  }
  return out;
};

/** Spreadsheet rows → one ImportTeam per team code × facility. */
export function teamsFromSheetRows(rows: MicroplanRow[]): ImportTeam[] {
  const byKey = new Map<string, ImportTeam>();
  for (const r of rows) {
    if (!r.teamCode && !r.facilityName) continue;
    const key = `${fold(r.teamCode)}|${fold(r.facilityName)}`;
    let t = byKey.get(key);
    if (!t) {
      t = {
        teamCode: r.teamCode.trim(),
        facilityName: r.facilityName.trim(),
        ward: r.ward.trim(),
        lga: r.lga?.trim() || undefined,
        state: r.state.trim(),
        weeks: new Map(),
        unscheduled: [],
      };
      byKey.set(key, t);
    }
    let any = false;
    const cells: [number, string][] = [
      [1, r.week1],
      [2, r.week2],
      [3, r.week3],
      [4, r.week4],
      [5, r.week5],
    ];
    for (const [week, cell] of cells) {
      const names = splitSettlementCell(cell);
      if (!names.length) continue;
      any = true;
      t.weeks.set(week, uniq([...(t.weeks.get(week) ?? []), ...names]));
    }
    if (!any && r.settlement) t.unscheduled = uniq([...t.unscheduled, r.settlement]);
  }
  return [...byKey.values()];
}

/* ---- DHIS2 lookups -------------------------------------------------------------- */

/** "kn Dala Health Post" → "dala health post": state prefix and punctuation dropped. */
const facilityKey = (s: string) =>
  fold(s)
    .replace(/^[a-z]{2}\s+/, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

const placeKey = (s: string) =>
  fold(s)
    .replace(/^[a-z]{2}\s+/, '')
    .replace(/\b(state|local government area|lga|ward)\b/g, '')
    .replace(/[^a-z0-9]+/g, '');

/** DHIS2 users for the given usernames (case-insensitive), username → UserRef. */
export async function fetchUsersByUsername(
  engine: Engine,
  usernames: string[]
): Promise<Map<string, UserRef>> {
  const wanted = Array.from(new Set(usernames.map((u) => u.trim()).filter(Boolean)));
  const out = new Map<string, UserRef>();
  for (let i = 0; i < wanted.length; i += 100) {
    const chunk = wanted.slice(i, i + 100);
    const data: any = await engine.query({
      users: {
        resource: 'users',
        params: {
          filter: [`username:in:[${chunk.join(',')}]`],
          fields: 'id,displayName~rename(name),username,userCredentials[username]',
          paging: 'false',
        },
      },
    });
    for (const u of data?.users?.users ?? []) {
      const username: string = u.username ?? u.userCredentials?.username ?? '';
      if (!username) continue;
      out.set(username.toLowerCase(), { id: u.id, username, name: u.name ?? u.displayName ?? username });
    }
  }
  return out;
}

/** Match a sheet's facility name (+ ward) to one of the plan's facilities. */
function matchFacility(
  facilities: PlanFacility[],
  byKey: Map<string, PlanFacility[]>,
  name: string,
  ward: string
): PlanFacility | null {
  const hits = byKey.get(facilityKey(name)) ?? [];
  if (hits.length === 1) return hits[0];
  if (hits.length > 1 && ward) {
    const wk = placeKey(ward);
    const inWard = hits.filter((f) => f.ancestors.some((a) => placeKey(a.name) === wk));
    if (inWard.length >= 1) return inWard[0];
  }
  return hits[0] ?? null;
}

/**
 * Settlement-name resolution against the register, one list per ward. The
 * lists are cached for the whole import (an upload of a whole LGA touches each
 * ward many times).
 */
export class SettlementResolver {
  private lists = new Map<string, Promise<Map<string, CellItem>>>();
  private consecutiveFailures = 0;

  /** ward lists that could not be fetched (their names were kept as typed) */
  failedLookups = 0;
  /** the last error from the register, for the caller to explain */
  lastError: unknown = null;
  /**
   * Set after three lookups in a row fail: the register is treated as down
   * for the rest of the import, so a sheet with many wards doesn't sit
   * through retries for every one of them.
   */
  serviceDown = false;

  private list(wardName: string, ancestorNames: string[]): Promise<Map<string, CellItem>> {
    const key = `${placeKey(wardName)}|${ancestorNames.map(placeKey).join('/')}`;
    let p = this.lists.get(key);
    if (!p) {
      p = (async () => {
        if (this.serviceDown) {
          this.failedLookups++;
          return new Map<string, CellItem>();
        }
        try {
          // a 502 is often momentary: retry it a couple of times
          const opts = await retryTransient(() => fetchWardSettlements(wardName, ancestorNames));
          this.consecutiveFailures = 0;
          const m = new Map<string, CellItem>();
          for (const o of opts) if (!m.has(fold(o.name))) m.set(fold(o.name), { id: o.id, name: o.name });
          return m;
        } catch (e) {
          // never fails the import: the names are kept, and the caller is told
          this.failedLookups++;
          this.lastError = e;
          if (++this.consecutiveFailures >= 3) this.serviceDown = true;
          return new Map<string, CellItem>();
        }
      })();
      this.lists.set(key, p);
    }
    return p;
  }

  /** {id, name} from the register, or a `name:` placeholder when not found. */
  async resolve(name: string, wardName: string, ancestorNames: string[]): Promise<CellItem> {
    const clean = name.trim();
    if (wardName) {
      for (const candidate of wardNameCandidates(wardName)) {
        const hit = (await this.list(candidate, ancestorNames)).get(fold(clean));
        if (hit) return hit;
      }
    }
    return { id: customSettlementId(clean), name: clean };
  }
}

/* ---- columns ----------------------------------------------------------------------- */

/**
 * A monthly period for imported data. Uploaded sheets are always laid out in
 * weeks 1–5 of one month; anything that isn't a monthly period id (an empty
 * value or a relative period such as THIS_MONTH, which old uploads could carry)
 * falls back to the month of `fallbackDate`.
 */
export function importPeriod(period: string, fallbackDate: string | Date): string {
  if (parsePeriod(period)?.kind === 'MONTHLY') return period;
  const d = new Date(fallbackDate);
  const ok = !Number.isNaN(d.getTime());
  const base = ok ? d : new Date();
  return `${base.getFullYear()}${String(base.getMonth() + 1).padStart(2, '0')}`;
}

/**
 * The period's columns plus any week the data uses that the month doesn't
 * have (a sheet can fill Week 5 of a four-week month). Extra weeks continue
 * the Monday–Sunday sequence past the month's end, so their dates stay honest.
 */
export function ensureWeekColumns(columns: PlanColumn[], maxWeek: number): PlanColumn[] {
  const out = [...columns];
  const weekCols = out.filter((c) => /^w\d+$/.test(c.key));
  if (!weekCols.length) return out;
  for (let n = weekCols.length + 1; n <= maxWeek; n++) {
    const prev = out[out.length - 1];
    const start = new Date(`${prev.end}T00:00:00`);
    start.setDate(start.getDate() + 1);
    const end = new Date(start);
    end.setDate(end.getDate() + 6);
    const iso = (d: Date) =>
      `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const M = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    out.push({
      key: `w${n}`,
      label: `Week ${n}`,
      range: `${start.getDate()} ${M[start.getMonth()]} – ${end.getDate()} ${M[end.getMonth()]}`,
      start: iso(start),
      end: iso(end),
    });
  }
  return out;
}

/* ---- ImportTeam[] → PlanRow[] --------------------------------------------------------- */

export interface ImportContext {
  programId: string;
  orgUnitId: string;
  source: 'upload' | 'migration';
  fileName: string;
}

export interface ImportResult {
  rows: PlanRow[];
  maxWeek: number;
  stats: {
    teams: number;
    unmatchedUsers: string[];
    unmatchedFacilities: string[];
    settlements: number;
    unresolvedSettlements: number;
    /** ward lists the settlement service could not supply (names kept as typed) */
    registerFailures: number;
    /** why the settlement service failed, when it did */
    registerError: unknown;
  };
}

/**
 * Resolve every team to a facility × user row. `facilities` may be passed in
 * when the caller already has them (the upgrade fetches once per org unit).
 */
export async function buildImportedRows(
  engine: Engine,
  teams: ImportTeam[],
  ctx: ImportContext,
  opts: { facilities?: PlanFacility[]; resolver?: SettlementResolver; users?: Map<string, UserRef> } = {}
): Promise<ImportResult> {
  // DHIS2 reads: retried on a gateway error before giving up
  const facilities =
    opts.facilities ?? (await retryTransient(() => fetchPlanFacilities(engine as any, ctx.orgUnitId, ctx.programId)));
  const byKey = new Map<string, PlanFacility[]>();
  for (const f of facilities) {
    const k = facilityKey(f.name);
    byKey.set(k, [...(byKey.get(k) ?? []), f]);
  }
  const users =
    opts.users ?? (await retryTransient(() => fetchUsersByUsername(engine, teams.map((t) => t.teamCode))));
  const resolver = opts.resolver ?? new SettlementResolver();

  const unmatchedUsers = new Set<string>();
  const unmatchedFacilities = new Set<string>();
  let settlements = 0;
  let unresolved = 0;
  let maxWeek = 0;
  const rows = new Map<string, PlanRow>();

  for (const t of teams) {
    const user = t.teamCode ? users.get(t.teamCode.toLowerCase()) ?? null : null;
    if (t.teamCode && !user) unmatchedUsers.add(t.teamCode);

    const match = matchFacility(facilities, byKey, t.facilityName, t.ward);
    if (!match && t.facilityName) unmatchedFacilities.add(t.facilityName);
    const facility: OrgUnitRef = match
      ? { id: match.id, name: match.name, level: match.level }
      : { id: `legacy:${facilityKey(t.facilityName) || 'unknown'}`, name: t.facilityName || 'Unknown facility', level: 0 };
    const ancestors = match?.ancestors ?? [];

    // Without a DHIS2 user the team code is what tells two rows apart.
    const key = user ? rowKey(facility.id, user.id) : `${facility.id}|team:${fold(t.teamCode) || '-'}`;

    // settlement lists are scoped by the facility's parent (the ward) when the
    // facility is known, otherwise by the sheet's ward / state text
    const scope = scopeOf(ancestors);
    const wardName = scope?.name ?? t.ward;
    const ancestorNames = scope ? scope.ancestorNames : [t.lga ?? '', t.state].filter(Boolean);

    const row: PlanRow = rows.get(key) ?? {
      key,
      facility,
      ancestors,
      user,
      // the team code is the matched user's username; an unmatched sheet code
      // stays only in `origin` until a planner assigns the row
      ...(user ? { teamCode: user.username } : {}),
      cells: {},
      origin: {
        source: ctx.source,
        fileName: ctx.fileName,
        teamCode: t.teamCode,
        facilityName: t.facilityName,
        ward: t.ward,
        ...(t.lga ? { lga: t.lga } : {}),
        state: t.state,
      },
    };

    for (const [week, names] of t.weeks) {
      maxWeek = Math.max(maxWeek, week);
      const col = `w${week}`;
      const items = [...(row.cells[col] ?? [])];
      for (const name of names) {
        const item = await resolver.resolve(name, wardName, ancestorNames);
        settlements++;
        if (item.id.startsWith('name:')) unresolved++;
        if (!items.some((i) => i.id === item.id)) items.push(item);
      }
      row.cells[col] = items;
    }
    if (t.unscheduled.length) {
      row.origin = { ...row.origin!, unscheduled: uniq([...(row.origin?.unscheduled ?? []), ...t.unscheduled]) };
    }
    rows.set(key, row);
  }

  return {
    rows: [...rows.values()],
    maxWeek,
    stats: {
      teams: teams.length,
      unmatchedUsers: [...unmatchedUsers],
      unmatchedFacilities: [...unmatchedFacilities],
      settlements,
      unresolvedSettlements: unresolved,
      registerFailures: resolver.failedLookups,
      registerError: resolver.lastError,
    },
  };
}

/* ---- merging into a plan ----------------------------------------------------------------- */

/** Thrown when the target plan is in review or approved and so can't take new rows. */
export class ImportBlockedError extends Error {
  constructor(public plan: CreatedPlan) {
    super(
      `The microplan for this programme, org unit and period is ${plan.status === 'APPROVED' ? 'approved' : 'awaiting review'}, so it can't be changed. Send it back first, or pick another period.`
    );
  }
}

export interface MergeMeta {
  id: string;
  programId: string;
  programName: string;
  orgUnitId: string;
  orgUnitName: string;
  period: string;
  by: UserRef;
  at: string;
  source: Omit<PlanSource, 'rowCount'>;
  /** for a new plan: who created it and when (defaults: `by` / `at`) */
  createdBy?: UserRef;
  createdAt?: string;
}

/**
 * Put imported rows into a plan, new or existing.
 *
 *  - `replace`: an imported row replaces a saved row with the same key (the
 *    Upload page: the sheet is the newer word on those teams).
 *  - `fill`: an imported row only lands where the plan has no row, or an empty
 *    one, with that key (the upgrade, when a plan was already built on the
 *    Create Microplan page: work done there is never overwritten).
 *
 * A plan that is in review or approved can't be changed: ImportBlockedError.
 */
export function mergeImportedRows(
  existing: CreatedPlan | null,
  imported: ImportResult,
  meta: MergeMeta,
  mode: 'replace' | 'fill'
): { plan: CreatedPlan; added: number; replaced: number; skipped: number } {
  if (existing && !isEditableStatus(existing.status)) throw new ImportBlockedError(existing);

  const columns = ensureWeekColumns(existing?.columns ?? planColumns(meta.period), imported.maxWeek);
  const rows = new Map((existing?.rows ?? []).map((r) => [r.key, r]));
  const hasCells = (r?: PlanRow) => !!r && Object.values(r.cells).some((c) => c.length > 0);

  let added = 0;
  let replaced = 0;
  let skipped = 0;
  for (const r of imported.rows) {
    const prev = rows.get(r.key);
    if (!prev) {
      rows.set(r.key, r);
      added++;
    } else if (!hasCells(prev) || mode === 'replace') {
      rows.set(r.key, { ...r, note: prev.note });
      if (hasCells(prev)) replaced++;
      else added++;
    } else {
      skipped++;
    }
  }

  const list = [...rows.values()];
  const history = [...(existing?.history ?? [])];
  if (!existing) history.push({ at: meta.at, by: meta.by, action: 'CREATED' });
  history.push({
    at: meta.at,
    by: meta.by,
    action: 'SAVED',
    comment:
      meta.source.kind === 'migration'
        ? `Converted from the uploaded file "${meta.source.fileName}" by the upgrade`
        : `Imported from the uploaded file "${meta.source.fileName}"`,
  });

  const plan: CreatedPlan = {
    version: 1,
    id: meta.id,
    programId: meta.programId,
    programName: meta.programName || existing?.programName || '',
    orgUnitId: meta.orgUnitId,
    orgUnitName: meta.orgUnitName || existing?.orgUnitName || '',
    schedule: existing?.schedule ?? 'MONTHLY',
    period: meta.period,
    status: existing?.status ?? 'DRAFT',
    createdBy: existing?.createdBy ?? meta.createdBy ?? meta.by,
    createdAt: existing?.createdAt ?? meta.createdAt ?? meta.at,
    updatedAt: meta.at,
    updatedBy: meta.by,
    reviewer: existing?.reviewer ?? null,
    rowCount: list.length,
    columns,
    rows: list,
    history: history.slice(-200),
    sources: [...(existing?.sources ?? []), { ...meta.source, rowCount: imported.rows.length }],
  };
  return { plan, added, replaced, skipped };
}
