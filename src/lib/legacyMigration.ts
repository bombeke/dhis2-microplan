import { NAMESPACE, isMissing, loadMicroplan, putKey, readIndex, type MicroplanIndexEntry } from './microplanStore';
import {
  createdPlanId,
  loadCreatedPlan,
  saveCreatedPlan,
  type CreatedPlan,
  type UserRef,
} from './createdPlanStore';
import {
  buildImportedRows,
  importPeriod,
  ImportBlockedError,
  mergeImportedRows,
  SettlementResolver,
  type ImportTeam,
} from './planImport';
import { fetchPlanFacilities, type PlanFacility } from '../hooks/useCreatePlan';
import { settlementNamesFromVisitKey } from './teamSettlements';

/**
 * One-time upgrade: legacy uploaded microplans → the Create Microplan structure.
 *
 *   legacy (deprecated)                 new
 *   dataStore/microplan/index      →    dataStore/microplan/created-index
 *   dataStore/microplan/plan:<id>  →    dataStore/microplan/created:<program>_<orgUnit>_<period>
 *
 * When it runs. The upgrade is offered only when BOTH hold:
 *   - the marker key dataStore/microplan/upgrades has no completed
 *     `legacyUploads` entry, and
 *   - the legacy `index` key lists at least one upload.
 * A fresh install (no legacy data) records the marker as done the first time
 * an administrator opens the app, so the upgrade never appears there. Once a
 * run converts every legacy upload, the marker is set to DONE and the feature
 * switches itself off for good.
 *
 * What it does, per target plan (uploads are grouped by programme × org unit ×
 * month, oldest first):
 *   - each upload's teams become facility × user rows (see planImport.ts);
 *   - a plan that did not exist before the run takes the rows with "replace"
 *     (a later upload wins over an earlier one, as on the old map); a plan
 *     already built on the Create Microplan page only takes rows it doesn't
 *     have yet ("fill"), so nothing entered there is overwritten;
 *   - a plan that is in review or approved is left alone, and the uploads for
 *     it are reported as skipped.
 *
 * It is resumable: progress is written to the marker after every plan, and a
 * retry only processes uploads not yet converted or skipped. The legacy keys
 * are NOT deleted — they stay as a backup, unread by the app.
 */

type Engine = { query: (q: unknown) => Promise<any>; mutate: (m: unknown) => Promise<any> };

export const UPGRADES_KEY = 'upgrades';
export const LEGACY_UPLOADS_UPGRADE = 'legacyUploads';

export interface LegacyUploadsUpgrade {
  status: 'DONE' | 'PARTIAL';
  /** true when there was never anything to convert (fresh install) */
  noLegacyData?: boolean;
  startedAt?: string;
  completedAt?: string;
  by?: UserRef;
  /** legacy upload id → created plan id it was converted into */
  migrated: Record<string, string>;
  /** legacy upload id → why it was not converted (the plan is in review/approved) */
  skipped: Record<string, string>;
  /** legacy upload id → error from the last attempt */
  failed: Record<string, string>;
}

type UpgradesDoc = Record<string, unknown> & { [LEGACY_UPLOADS_UPGRADE]?: LegacyUploadsUpgrade };

const empty = (): LegacyUploadsUpgrade => ({ status: 'PARTIAL', migrated: {}, skipped: {}, failed: {} });

async function readUpgrades(engine: Engine): Promise<UpgradesDoc> {
  try {
    const res: any = await engine.query({ u: { resource: `dataStore/${NAMESPACE}/${UPGRADES_KEY}` } });
    return res.u && typeof res.u === 'object' ? res.u : {};
  } catch (e) {
    if (isMissing(e)) return {};
    throw e;
  }
}

async function writeUpgrade(engine: Engine, state: LegacyUploadsUpgrade) {
  const doc = await readUpgrades(engine);
  await putKey(engine, UPGRADES_KEY, { ...doc, [LEGACY_UPLOADS_UPGRADE]: state });
}

export interface UpgradeCheck {
  /** the upgrade should be offered */
  needed: boolean;
  /** legacy uploads still to convert */
  pending: MicroplanIndexEntry[];
  state: LegacyUploadsUpgrade | null;
  /** no marker and no legacy data: a fresh install, to be marked done */
  freshInstall: boolean;
}

/** Is the upgrade needed? Cheap: the marker key and the legacy index only. */
export async function checkLegacyUpgrade(engine: Engine): Promise<UpgradeCheck> {
  const doc = await readUpgrades(engine);
  const state = doc[LEGACY_UPLOADS_UPGRADE] ?? null;
  if (state?.status === 'DONE') return { needed: false, pending: [], state, freshInstall: false };

  const index = await readIndex(engine);
  const handled = new Set([...Object.keys(state?.migrated ?? {}), ...Object.keys(state?.skipped ?? {})]);
  const pending = index.filter((e) => !handled.has(e.id));
  return {
    needed: pending.length > 0,
    pending,
    state,
    freshInstall: !state && index.length === 0,
  };
}

/** Record that there is nothing to upgrade, so the check never offers it again. */
export async function markFreshInstall(engine: Engine, by: UserRef) {
  const now = new Date().toISOString();
  await writeUpgrade(engine, {
    ...empty(),
    status: 'DONE',
    noLegacyData: true,
    startedAt: now,
    completedAt: now,
    by,
  });
}

/** A legacy team plan → ImportTeam (visit keys → names, grouped by week). */
function teamsFromLegacy(plan: NonNullable<Awaited<ReturnType<typeof loadMicroplan>>>): ImportTeam[] {
  const byId = new Map((plan.settlements ?? []).map((s) => [s.id, s]));
  return (plan.teamPlans ?? []).map((tp) => {
    const weeks = new Map<number, string[]>();
    const unscheduled: string[] = [];
    for (const [key, ws] of Object.entries(tp.visits ?? {})) {
      const names = settlementNamesFromVisitKey(key, byId);
      if (!names.length) continue;
      if (!ws?.length) unscheduled.push(...names);
      for (const w of ws ?? []) {
        if (!Number.isInteger(w) || w < 1) continue;
        weeks.set(w, [...(weeks.get(w) ?? []), ...names]);
      }
    }
    return {
      teamCode: tp.teamCode ?? '',
      facilityName: tp.facilityName ?? '',
      ward: tp.ward ?? '',
      lga: tp.lga,
      state: tp.state ?? '',
      weeks,
      unscheduled,
    };
  });
}

export interface UpgradeProgress {
  done: number;
  total: number;
  current?: string;
}

export interface UpgradeOutcome {
  state: LegacyUploadsUpgrade;
  plansWritten: number;
  rowsAdded: number;
  unmatchedUsers: string[];
  unmatchedFacilities: string[];
  unresolvedSettlements: number;
}

/** Run (or resume) the upgrade. Never throws for a single bad upload: it is recorded in `failed`. */
export async function runLegacyUpgrade(
  engine: Engine,
  by: UserRef,
  onProgress?: (p: UpgradeProgress) => void
): Promise<UpgradeOutcome> {
  const check = await checkLegacyUpgrade(engine);
  const state: LegacyUploadsUpgrade = {
    ...(check.state ?? empty()),
    status: 'PARTIAL',
    failed: {},
    startedAt: check.state?.startedAt ?? new Date().toISOString(),
    by,
  };

  // group by target plan, oldest upload first so later uploads win
  const groups = new Map<string, MicroplanIndexEntry[]>();
  for (const e of [...check.pending].sort((a, b) => (a.uploadedAt ?? '').localeCompare(b.uploadedAt ?? ''))) {
    if (!e.programId || !e.orgUnitId) {
      state.skipped[e.id] = 'No programme or org unit recorded on the upload.';
      continue;
    }
    const id = createdPlanId(e.programId, e.orgUnitId, importPeriod(e.period, e.uploadedAt));
    groups.set(id, [...(groups.get(id) ?? []), e]);
  }

  const facilitiesCache = new Map<string, Promise<PlanFacility[]>>();
  const facilitiesFor = (orgUnitId: string, programId: string) => {
    const k = `${orgUnitId}|${programId}`;
    if (!facilitiesCache.has(k)) facilitiesCache.set(k, fetchPlanFacilities(engine as any, orgUnitId, programId));
    return facilitiesCache.get(k)!;
  };
  const resolver = new SettlementResolver();

  const total = check.pending.length;
  let done = Object.keys(state.skipped).filter((k) => check.pending.some((p) => p.id === k)).length;
  let plansWritten = 0;
  let rowsAdded = 0;
  const unmatchedUsers = new Set<string>();
  const unmatchedFacilities = new Set<string>();
  let unresolvedSettlements = 0;

  for (const [planId, entries] of groups) {
    let plan: CreatedPlan | null;
    try {
      plan = await loadCreatedPlan(engine, planId);
    } catch (e) {
      for (const en of entries) state.failed[en.id] = (e as Error).message;
      done += entries.length;
      continue;
    }
    // a plan that predates this run was built on the Create Microplan page
    const existedBefore = !!plan && !Object.values(state.migrated).includes(planId);
    const expectedUpdatedAt = plan?.updatedAt ?? null;
    const converted: string[] = [];

    for (const entry of entries) {
      onProgress?.({ done, total, current: entry.fileName });
      try {
        const legacy = await loadMicroplan(engine, entry.id);
        if (!legacy) {
          state.skipped[entry.id] = 'The upload’s data key no longer exists.';
          done++;
          continue;
        }
        const period = importPeriod(legacy.period, legacy.uploadedAt);
        const imported = await buildImportedRows(
          engine,
          teamsFromLegacy(legacy),
          { programId: legacy.programId, orgUnitId: legacy.orgUnitId, source: 'migration', fileName: legacy.fileName },
          { facilities: await facilitiesFor(legacy.orgUnitId, legacy.programId), resolver }
        );
        const uploader: UserRef = {
          id: legacy.uploadedById ?? '',
          username: legacy.uploadedBy ?? '',
          name: legacy.uploadedBy ?? '',
        };
        const merged = mergeImportedRows(
          plan,
          imported,
          {
            id: planId,
            programId: legacy.programId,
            programName: legacy.programName,
            orgUnitId: legacy.orgUnitId,
            orgUnitName: legacy.orgUnitName,
            period,
            by,
            at: new Date().toISOString(),
            createdBy: uploader,
            createdAt: legacy.uploadedAt,
            source: {
              kind: 'migration',
              fileName: legacy.fileName,
              importedAt: new Date().toISOString(),
              importedBy: by,
              legacyId: legacy.id,
              uploadedBy: legacy.uploadedBy,
              uploadedAt: legacy.uploadedAt,
            },
          },
          existedBefore ? 'fill' : 'replace'
        );
        plan = merged.plan;
        rowsAdded += merged.added + merged.replaced;
        converted.push(entry.id);
        imported.stats.unmatchedUsers.forEach((u) => unmatchedUsers.add(u));
        imported.stats.unmatchedFacilities.forEach((f) => unmatchedFacilities.add(f));
        unresolvedSettlements += imported.stats.unresolvedSettlements;
      } catch (e) {
        if (e instanceof ImportBlockedError) {
          state.skipped[entry.id] = `Plan ${planId} is ${e.plan.status === 'APPROVED' ? 'approved' : 'awaiting review'}; left unchanged.`;
        } else {
          state.failed[entry.id] = (e as Error).message;
        }
      }
      done++;
    }

    if (plan && converted.length) {
      try {
        await saveCreatedPlan(engine, plan, { expectedUpdatedAt });
        plansWritten++;
        for (const id of converted) state.migrated[id] = planId;
      } catch (e) {
        for (const id of converted) state.failed[id] = (e as Error).message;
      }
    }
    // progress survives an interrupted run
    await writeUpgrade(engine, state);
  }

  onProgress?.({ done: total, total });
  if (Object.keys(state.failed).length === 0) {
    state.status = 'DONE';
    state.completedAt = new Date().toISOString();
  }
  await writeUpgrade(engine, state);
  return {
    state,
    plansWritten,
    rowsAdded,
    unmatchedUsers: [...unmatchedUsers],
    unmatchedFacilities: [...unmatchedFacilities],
    unresolvedSettlements,
  };
}
