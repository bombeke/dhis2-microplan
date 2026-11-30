import buffer from '@turf/buffer';
import {
  canonicalRegisterProps,
  getEnvironment,
  type FeatureServerFields,
} from './environmentSettings';

/**
 * Access to the "Settlements_in_Nigeria" GRID3 settlement-NAMES FeatureServer.
 *
 * Unlike the GRID3 v4.0 settlement-extents layer (which has NO name fields and
 * must be queried spatially), this layer is POINT geometry with named
 * attributes — notably `set_name` (settlement name), plus wardname, lganame,
 * statename. So we can filter directly by settlement name with a SQL `where`
 * clause, which is what step 1 requires. Those are the default column names:
 * the ones actually queried come from Settings → Environment
 * (featureServerFields, registerFields).
 *
 * The features are points; step 2 asks for a maplibre `fill` layer, so we
 * buffer each point into a small polygon (turf) and return a polygon
 * FeatureCollection suitable for a fill layer.
 */

// Service URLs, buffer radii, page sizes and the services' column names
// (featureServerFields / registerFields) come from Settings → Environment.

/** outFields for the FeatureServer: the configured name, ward, LGA, state and id columns. */
const outFieldsOf = (f: FeatureServerFields) =>
  Array.from(new Set([f.name, f.ward, f.lga, f.state, f.id])).join(',');

/**
 * Copy the configured FeatureServer columns onto the property names the rest
 * of the app reads (set_name, wardname, lganame, statename, set_id), so the
 * map popups and flagging keep working when the service's columns differ.
 */
function canonicalFeatureServerProps(
  props: Record<string, unknown>,
  f: FeatureServerFields
): Record<string, unknown> {
  const out = { ...props };
  const copy = (to: string, from: string) => {
    if (props[from] !== undefined) out[to] = props[from];
  };
  copy('set_name', f.name);
  copy('wardname', f.ward);
  copy('lganame', f.lga);
  copy('statename', f.state);
  copy('set_id', f.id);
  return out;
}


export interface SettlementNameFeatureProps {
  set_name: string;
  wardname?: string;
  lganame?: string;
  statename?: string;
  set_id?: string;
  week?: number; // stamped by the caller so the map can colour by week
}
export interface LocalSettlementNameFeatureProps {
  settlement: string;
  ward?: string;
  lga?: string;
  state?: string;
  id?: string;
  week?: number; // stamped by the caller so the map can colour by week
}

/** Escape a value for an ArcGIS SQL where clause (single quotes doubled). */
export function sqlQuote(v: string): string {
  return `'${v.replace(/'/g, "''")}'`;
}

/**
 * Settlements from the register by id — what a Create Microplan cell stores.
 * Ids are matched on the configured register id column; numeric ids are sent
 * unquoted so an integer column compares correctly. Points are buffered into
 * small polygons for the map's fill layer, like the by-name lookup.
 */
export async function fetchSettlementsByIds(
  ids: string[],
  opts?: { bufferMeters?: number; signal?: AbortSignal; chunkSize?: number }
): Promise<GeoJSON.FeatureCollection> {
  const env = getEnvironment();
  const rf = env.registerFields;
  const bufferMeters = opts?.bufferMeters ?? env.outreachBufferMeters;
  const chunkSize = opts?.chunkSize ?? env.nameQueryChunkSize;
  const cleaned = Array.from(new Set(ids.map((i) => i.trim()).filter(Boolean)));
  const out: GeoJSON.Feature[] = [];
  const numeric = cleaned.every((i) => /^\d+$/.test(i));

  for (let i = 0; i < cleaned.length; i += chunkSize) {
    const chunk = cleaned.slice(i, i + chunkSize);
    const list = chunk.map((v) => (numeric ? v : sqlQuote(v))).join(',');
    const params = new URLSearchParams({ filter: `${rf.id} IN (${list})` });
    const res = await fetch(`${env.settlementItemsUrl}?${params.toString()}`, { signal: opts?.signal });
    if (!res.ok) throw new Error(`Settlements query failed: ${res.status}`);
    const fc = (await res.json()) as GeoJSON.FeatureCollection;
    for (const f of fc.features ?? []) {
      if (!f.geometry) continue;
      f.properties = canonicalRegisterProps((f.properties ?? {}) as Record<string, unknown>, rf);
      if (f.geometry.type === 'Point') {
        try {
          const buffered = buffer(f as any, bufferMeters, { units: 'meters' });
          if (buffered) {
            buffered.properties = { ...(f.properties ?? {}) };
            out.push(buffered as GeoJSON.Feature);
          }
        } catch {
          /* skip un-bufferable */
        }
      } else {
        out.push(f);
      }
    }
  }
  return { type: 'FeatureCollection', features: out };
}

/**
 * Query the settlements service for the given settlement names and return a
 * polygon FeatureCollection (points buffered to small polygons for a fill
 * layer). Names are matched case-insensitively on `set_name`. Chunks the names
 * into batches to keep the where clause within server limits.
 */
export async function fetchSettlementsByNameLocal(
  names: string[],
  opts?: {
    ward?: string;
    state?: string;
    lga?: string;
    url?: string;
    bufferMeters?: number;
    signal?: AbortSignal;
    chunkSize?: number;
  }
): Promise<GeoJSON.FeatureCollection> {
  const env = getEnvironment();
  const url = opts?.url ?? env.settlementItemsUrl;
  const bufferMeters = opts?.bufferMeters ?? env.outreachBufferMeters;
  const chunkSize = opts?.chunkSize ?? env.nameQueryChunkSize;

  const cleaned = Array.from(
    new Set(names.map((n) => n.trim()).filter((n) => n.length > 0))
  );
  const out: GeoJSON.Feature[] = [];
  if (cleaned.length === 0) return { type: 'FeatureCollection', features: out };

  const rf = env.registerFields;
  const scope: string[] = [];
  const ward = opts?.ward?.trim();
  const state = opts?.state?.trim();
  if (ward) scope.push(`${rf.ward}=${sqlQuote(ward)}`);
  if (state) scope.push(`${rf.state}=${sqlQuote(state)}`);

  for (let i = 0; i < cleaned.length; i += chunkSize) {
    const chunk = cleaned.slice(i, i + chunkSize);
    const inListOr = chunk.map((n) => `${rf.name} ILIKE ${sqlQuote(n)}`);
    const filterOr = [`(${inListOr.join(' OR ')})`, ...scope].join(' AND ');

    const params = new URLSearchParams({
      filter: filterOr,
    });
    const res = await fetch(`${url}?${params.toString()}`, { signal: opts?.signal });
    if (!res.ok) throw new Error(`Settlements query failed: ${res.status}`);
    const fc = (await res.json()) as GeoJSON.FeatureCollection;

    for (const f of fc.features ?? []) {
      if (!f.geometry) continue;
      f.properties = canonicalRegisterProps((f.properties ?? {}) as Record<string, unknown>, rf);
      if (f.geometry.type === 'Point') {
        try {
          const buffered = buffer(f as any, bufferMeters, { units: 'meters' });
          if (buffered) {
            buffered.properties = { ...(f.properties ?? {}) };
            out.push(buffered as GeoJSON.Feature);
          }
        } catch {
          /* skip un-bufferable */
        }
      } else {
        out.push(f);
      }
    }
  }

  return { type: 'FeatureCollection', features: out };
}
/**
 * Query the settlements service for the given settlement names and return a
 * polygon FeatureCollection (points buffered to small polygons for a fill
 * layer). Names are matched case-insensitively on `set_name`. Chunks the names
 * into batches to keep the where clause within server limits.
 */
export async function fetchSettlementsByName(
  names: string[],
  opts?: {
    ward?: string;
    state?: string;
    url?: string;
    bufferMeters?: number;
    signal?: AbortSignal;
    chunkSize?: number;
  }
): Promise<GeoJSON.FeatureCollection> {
  const env = getEnvironment();
  const url = opts?.url ?? env.settlementNamesFeatureServerUrl;
  const bufferMeters = opts?.bufferMeters ?? env.outreachBufferMeters;
  const chunkSize = opts?.chunkSize ?? env.nameQueryChunkSize;

  const cleaned = Array.from(
    new Set(names.map((n) => n.trim()).filter((n) => n.length > 0))
  );
  const out: GeoJSON.Feature[] = [];
  if (cleaned.length === 0) return { type: 'FeatureCollection', features: out };

  const scope: string[] = [];
  const ward = opts?.ward?.trim();
  const state = opts?.state?.trim();
  const fs = env.featureServerFields;
  if (ward) scope.push(`UPPER(${fs.ward}) = ${sqlQuote(ward.toUpperCase())}`);
  if (state) scope.push(`UPPER(${fs.state}) = ${sqlQuote(state.toUpperCase())}`);

  for (let i = 0; i < cleaned.length; i += chunkSize) {
    const chunk = cleaned.slice(i, i + chunkSize);
    const inList = chunk.map((n) => sqlQuote(n.toUpperCase())).join(',');
    const where = [`UPPER(${fs.name}) IN (${inList})`, ...scope].join(' AND ');

    const params = new URLSearchParams({
      f: 'geojson',
      where,
      outFields: outFieldsOf(fs),
      returnGeometry: 'true',
      outSR: '4326',
    });

    const res = await fetch(`${url}/query?${params.toString()}`, { signal: opts?.signal });
    if (!res.ok) throw new Error(`Settlements query failed: ${res.status}`);
    const fc = (await res.json()) as GeoJSON.FeatureCollection;

    for (const f of fc.features ?? []) {
      if (!f.geometry) continue;
      f.properties = canonicalFeatureServerProps((f.properties ?? {}) as Record<string, unknown>, fs);
      if (f.geometry.type === 'Point') {
        try {
          const buffered = buffer(f as any, bufferMeters, { units: 'meters' });
          if (buffered) {
            buffered.properties = { ...(f.properties ?? {}) };
            out.push(buffered as GeoJSON.Feature);
          }
        } catch {
          /* skip un-bufferable */
        }
      } else {
        out.push(f);
      }
    }
  }

  return { type: 'FeatureCollection', features: out };
}



/**
 * Access to the "Settlements_in_Nigeria" GRID3 settlement-NAMES FeatureServer.
 *
 * POINT geometry with named attributes — `set_name`, wardname, lganame,
 * statename. This variant fetches ALL settlements in a given state by
 * `statename`, paging through the service, and returns a polygon
 * FeatureCollection (points buffered to small polygons for a fill layer).
 */

/**
 * Query the settlements service for all settlements in the given state and
 * return a polygon FeatureCollection (points buffered to small polygons for a
 * fill layer). The state name is matched case-insensitively on `statename`.
 * Pages through results via resultOffset until the server stops returning
 * `exceededTransferLimit`.
 */
export async function fetchSettlementsByState(
  state: string,
  opts?: {
    url?: string;
    bufferMeters?: number;
    signal?: AbortSignal;
    pageSize?: number;
  }
): Promise<GeoJSON.FeatureCollection> {
  const env = getEnvironment();
  const url = opts?.url ?? env.settlementNamesFeatureServerUrl;
  const bufferMeters = opts?.bufferMeters ?? env.contextBufferMeters;
  const pageSize = opts?.pageSize ?? env.featureServerPageSize;

  const out: GeoJSON.Feature[] = [];
  const stateName = state.trim();
  if (!stateName) return { type: 'FeatureCollection', features: out };

  const fs = env.featureServerFields;
  const where = `UPPER(${fs.state}) = ${sqlQuote(stateName.toUpperCase())}`;

  // settlement id -> already emitted. Cheap O(1) guard; also stops us paying the
  // turf buffer cost on a duplicate we're going to throw away anyway.
  const seen = new Set<string>();

  let offset = 0;
  // eslint-disable-next-line no-constant-condition
  while (true) {
    const params = new URLSearchParams({
      f: 'geojson',
      where,
      outFields: outFieldsOf(fs),
      returnGeometry: 'true',
      outSR: '4326',
      // stable paging — without an order, offsets can repeat/skip rows
      orderByFields: fs.orderBy,
      resultOffset: String(offset),
      resultRecordCount: String(pageSize),
    });

    const res = await fetch(`${url}/query?${params.toString()}`, { signal: opts?.signal });
    if (!res.ok) throw new Error(`Settlements query failed: ${res.status}`);
    const fc = (await res.json()) as GeoJSON.FeatureCollection & {
      exceededTransferLimit?: boolean;
      properties?: { exceededTransferLimit?: boolean };
    };

    const features = fc.features ?? [];
    for (const f of features) {
      if (!f.geometry) continue;

      const props = canonicalFeatureServerProps((f.properties ?? {}) as Record<string, unknown>, fs);
      const id =
        props.set_id != null
          ? String(props.set_id)
          : f.id != null
            ? String(f.id)
            : null;

      if (id != null) {
        if (seen.has(id)) continue; // dedupe before buffering
        seen.add(id);
      }

      if (f.geometry.type === 'Point') {
        try {
          const buffered = buffer(f as any, bufferMeters, { units: 'meters' });
          if (buffered) {
            buffered.properties = { ...props };
            out.push(buffered as GeoJSON.Feature);
          }
        } catch {
          /* skip un-bufferable */
        }
      } else {
        out.push(f);
      }
    }

    const more =
      fc.exceededTransferLimit ??
      fc.properties?.exceededTransferLimit ??
      features.length === pageSize;

    if (!more || features.length === 0) break;
    offset += features.length;
  }

  return { type: 'FeatureCollection', features: out };
}