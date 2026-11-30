import bbox from '@turf/bbox';
import { getEnvironment } from './environmentSettings';

/**
 * GRID3 NGA Settlement Extents v4.0 access.
 *
 * IMPORTANT: the v4.0 FeatureServer has NO ward/state/settlement-name attribute
 * fields — its columns are block_id, country, iso3, extent_type, mgrs_code,
 * building metrics, composite_class, etc. So we cannot filter by `ward_name`.
 * Instead we filter SPATIALLY: take the selected org unit's geometry, compute
 * its bounding box, and query the FeatureServer for settlement blocks whose
 * geometry intersects that envelope. This works for any org-unit level (state,
 * LGA, ward, facility catchment) as long as the unit has geometry in DHIS2.
 *
 * The layer URL, page size, page cap and attribute names (grid3Fields; the
 * defaults are the v4.0 names above) come from Settings → Environment.
 */

export interface Grid3Settlement {
  id?: string | number | undefined; // block_id
  extentType?: string; // "Built-up Area" | "Small Settlement Area"
  areaSqm?: number | null;
  compositeClass?: string | null;
  geometry: GeoJSON.Polygon | GeoJSON.MultiPolygon;
  set_name?: string;
  wardname?: string;
  lganame?: string;
  statename?: string;
  set_id?: string;
}

export interface Grid3FetchResult {
  settlements: Grid3Settlement[];
  exceededTransferLimit: boolean; // true if the server capped the result set
}

/** [minLng, minLat, maxLng, maxLat] envelope from any GeoJSON geometry. */
export function geometryToEnvelope(
  geometry: GeoJSON.Geometry
): [number, number, number, number] {
  return bbox({ type: 'Feature', geometry, properties: {} }) as [
    number,
    number,
    number,
    number
  ];
}

/**
 * Query GRID3 v4.0 for settlement blocks intersecting the given envelope.
 * Returns GeoJSON-normalised polygons. Paginates via resultOffset until the
 * server stops reporting exceededTransferLimit (bounded by maxPages).
 */
export async function fetchGrid3ByEnvelope(
  envelope: [number, number, number, number],
  opts?: { url?: string; maxPages?: number; pageSize?: number; signal?: AbortSignal }
): Promise<Grid3FetchResult> {
  const env = getEnvironment();
  const url = opts?.url ?? env.grid3ExtentsFeatureServerUrl;
  const pageSize = opts?.pageSize ?? env.featureServerPageSize;
  const maxPages = opts?.maxPages ?? env.grid3MaxPages; // cap to avoid pulling a whole country
  const gf = env.grid3Fields;
  const [minX, minY, maxX, maxY] = envelope;

  const settlements: Grid3Settlement[] = [];
  let offset = 0;
  let exceeded = false;

  for (let page = 0; page < maxPages; page++) {
    const params = new URLSearchParams({
      f: 'geojson',
      where: '1=1',
      outFields: Array.from(new Set([gf.id, gf.extentType, gf.area, gf.compositeClass])).join(','),
      geometry: JSON.stringify({
        xmin: minX,
        ymin: minY,
        xmax: maxX,
        ymax: maxY,
        spatialReference: { wkid: 4326 },
      }),
      geometryType: 'esriGeometryEnvelope',
      inSR: '4326',
      outSR: '4326',
      spatialRel: 'esriSpatialRelIntersects',
      returnGeometry: 'true',
      resultRecordCount: String(pageSize),
      resultOffset: String(offset),
    });

    const res = await fetch(`${url}/query?${params.toString()}`, { signal: opts?.signal });
    if (!res.ok) throw new Error(`GRID3 query failed: ${res.status}`);
    const fc = (await res.json()) as GeoJSON.FeatureCollection & {
      properties?: { exceededTransferLimit?: boolean };
      exceededTransferLimit?: boolean;
    };

    const feats = fc.features ?? [];
    for (const f of feats) {
      if (!f.geometry) continue;
      if (f.geometry.type !== 'Polygon' && f.geometry.type !== 'MultiPolygon') continue;
      const p = (f.properties ?? {}) as Record<string, any>;
      settlements.push({
        id: String(p[gf.id] ?? f.id ?? `${offset}-${settlements.length}`),
        extentType: String(p[gf.extentType] ?? ''),
        areaSqm: p[gf.area] != null ? Number(p[gf.area]) : null,
        compositeClass: p[gf.compositeClass] ?? null,
        geometry: f.geometry as GeoJSON.Polygon | GeoJSON.MultiPolygon,
      });
    }

    exceeded = Boolean(fc.exceededTransferLimit || fc.properties?.exceededTransferLimit);
    if (!exceeded || feats.length === 0) break;
    offset += feats.length;
  }

  return { settlements, exceededTransferLimit: exceeded };
}
