import { NAMESPACE, isMissing } from './microplanStore';
import { SETTINGS_KEY, emptySettings } from './microplanSettings';
import { CREATED_INDEX_KEY } from './createdPlanStore';
import { UPGRADES_KEY } from './legacyMigration';

/**
 * The fixed keys of the `microplan` dataStore namespace, created with their
 * default values when the app starts, so that no key is read or updated
 * before it exists.
 *
 *   settings       -> MicroplanSettings        (defaults: no grants, built-in environment)
 *   created-index  -> CreatedPlanIndexEntry[]  (no microplans yet)
 *   upgrades       -> UpgradesDoc              (no upgrade recorded yet)
 *
 * Keys made per record (created:<id>, gps:<state>:<lga>, dup:<program>:<ou>)
 * are not listed here: they are created when their record is first saved. The
 * legacy `index` key is deliberately absent too: it is read only by the
 * one-time upgrade, and creating it would make no difference to that check.
 *
 * Defaults written here are exactly what the readers already assume for a
 * missing key, so creating them changes nothing about how the app behaves.
 * In particular the settings key keeps `environmentReviewedAt` empty, so
 * administrators are still asked to review the environment.
 */
export const REQUIRED_KEYS: { key: string; initial: () => unknown }[] = [
  { key: SETTINGS_KEY, initial: () => emptySettings() },
  { key: CREATED_INDEX_KEY, initial: () => [] },
  { key: UPGRADES_KEY, initial: () => ({}) },
];

type Engine = { query: (q: unknown) => Promise<any>; mutate: (m: unknown) => Promise<any> };

const statusOf = (e: any): number | undefined =>
  e?.details?.httpStatusCode ?? e?.details?.status ?? e?.status ?? e?.httpStatusCode;

export interface EnsureKeysResult {
  created: string[];
  /** key → why it could not be created (e.g. no write access to the namespace) */
  failed: Record<string, string>;
}

/** The keys already in the namespace; empty when the namespace doesn't exist yet. */
async function existingKeys(engine: Engine): Promise<Set<string>> {
  try {
    const res: any = await engine.query({ keys: { resource: `dataStore/${NAMESPACE}` } });
    return new Set(Array.isArray(res.keys) ? res.keys : []);
  } catch (e) {
    if (isMissing(e)) return new Set();
    throw e;
  }
}

/**
 * Create every required key that is missing, with its default value.
 *
 * A key another session creates at the same moment answers 409, which counts
 * as success. A user who may not write the namespace gets 403: that is
 * recorded rather than thrown, because the app still works for them on the
 * same defaults, and the next administrator to open it creates the keys.
 */
export async function ensureNamespaceKeys(engine: Engine): Promise<EnsureKeysResult> {
  const have = await existingKeys(engine);
  const result: EnsureKeysResult = { created: [], failed: {} };
  for (const { key, initial } of REQUIRED_KEYS) {
    if (have.has(key)) continue;
    try {
      await engine.mutate({
        resource: `dataStore/${NAMESPACE}/${key}`,
        type: 'create',
        data: initial(),
      });
      result.created.push(key);
    } catch (e) {
      if (statusOf(e) === 409) continue;
      result.failed[key] = (e as Error)?.message ?? String(e);
    }
  }
  if (Object.keys(result.failed).length) {
    console.warn('[microplan] could not create dataStore keys:', result.failed);
  }
  return result;
}

let pending: Promise<EnsureKeysResult> | null = null;

/**
 * ensureNamespaceKeys, once per page load. Concurrent callers share the same
 * run; a run that throws (the namespace couldn't even be listed) is forgotten
 * so the next caller tries again.
 */
export function ensureNamespaceKeysOnce(engine: Engine): Promise<EnsureKeysResult> {
  pending ??= ensureNamespaceKeys(engine).catch((e) => {
    pending = null;
    throw e;
  });
  return pending;
}
