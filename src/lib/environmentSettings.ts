/**
 * Deployment-specific configuration: external service URLs, map defaults,
 * paging limits and cache lifetimes.
 *
 * These used to be constants scattered through the code, which meant a new
 * deployment (another country, a self-hosted settlement register, a private
 * tile server) needed a rebuild. They now live in the app settings key
 * (dataStore/microplan/settings → `environment`) and are edited on
 * Settings → Environment.
 *
 * Every field has a built-in default so a fresh install works out of the box,
 * but the defaults point at one particular deployment's services. Until an
 * administrator has reviewed and saved them, `environment` is missing from the
 * stored key and the app reminds administrators to set them (see
 * `isEnvironmentConfigured`).
 *
 * Library code reads the active values through `getEnvironment()` at call
 * time. The holder is filled whenever the settings key is read or saved
 * (readSettings / writeSettings), which happens before any page renders,
 * because the permission check waits on the settings query.
 */

export interface BasemapUrls {
  /** XYZ raster tile template for the OpenStreetMap basemaps; `{s}` → subdomain */
  osmTileUrl: string;
  osmAttribution: string;
  /** XYZ raster tile template for the satellite basemap */
  imageryTileUrl: string;
  imageryAttribution: string;
  /** maplibre glyphs template, needed for any text label on the map */
  glyphsUrl: string;
  /** basemap the map page opens with: osmLight | osm | osmDark | imagery | none */
  defaultBasemapId: string;
}

export interface EnvironmentSettings {
  /** Shown in permission messages and wherever the app names itself. */
  appTitle: string;
  /** Tracker program drawn on the map when no program is picked in the filter. */
  defaultMapProgramId: string;

  /** pg_featureserv items endpoint of the settlement register (GeoJSON). */
  settlementItemsUrl: string;
  /** ArcGIS FeatureServer layer of named settlement points. */
  settlementNamesFeatureServerUrl: string;
  /** ArcGIS FeatureServer layer of GRID3 settlement extents. */
  grid3ExtentsFeatureServerUrl: string;

  /** Rows per request to the settlement register. */
  settlementPageSize: number;
  /** Upper bound on register pages fetched for one scope (runaway guard). */
  settlementMaxPages: number;
  /** Register pages requested in parallel. */
  settlementConcurrency: number;
  /** Rows per request to the ArcGIS services. */
  featureServerPageSize: number;
  /** Settlement names per request when looking settlements up by name. */
  nameQueryChunkSize: number;
  /** Radius (m) of the polygon drawn around an outreach settlement point. */
  outreachBufferMeters: number;
  /** Radius (m) of the polygon drawn around a state-wide settlement point. */
  contextBufferMeters: number;

  /** Initial map centre and zoom, before any data is fitted. */
  mapCenterLng: number;
  mapCenterLat: number;
  mapZoom: number;
  basemaps: BasemapUrls;

  /** How long DHIS2 metadata and settlement lookups are cached, in minutes. */
  cacheMinutes: number;
}

export const DEFAULT_ENVIRONMENT: EnvironmentSettings = {
  appTitle: 'Outreach Microplan & Coverage',
  defaultMapProgramId: '',

  settlementItemsUrl: 'https://maps.jsinigeria.org/collections/public.ng_settlements/items.json',
  settlementNamesFeatureServerUrl:
    'https://services3.arcgis.com/BU6Aadhn6tbBEdyk/arcgis/rest/services/Settlements_in_Nigeria/FeatureServer/0',
  grid3ExtentsFeatureServerUrl:
    'https://services3.arcgis.com/BU6Aadhn6tbBEdyk/arcgis/rest/services/GRID3_NGA_settlement_extents_v4_0/FeatureServer/0',

  settlementPageSize: 10_000,
  settlementMaxPages: 80,
  settlementConcurrency: 4,
  featureServerPageSize: 2000,
  nameQueryChunkSize: 100,
  outreachBufferMeters: 500,
  contextBufferMeters: 150,

  mapCenterLng: 8.6753,
  mapCenterLat: 9.082,
  mapZoom: 5.5,
  basemaps: {
    osmTileUrl: 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',
    osmAttribution: '© OpenStreetMap contributors',
    imageryTileUrl:
      'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
    imageryAttribution: 'Tiles © Esri',
    glyphsUrl: 'https://demotiles.maplibre.org/font/{fontstack}/{range}.pbf',
    defaultBasemapId: 'osmLight',
  },

  cacheMinutes: 10,
};

export const BASEMAP_IDS = ['osmLight', 'osm', 'osmDark', 'imagery', 'none'] as const;

/* ---- normalisation ----------------------------------------------------------- */

const str = (v: unknown, d: string) => (typeof v === 'string' && v.trim() ? v.trim() : d);
/** Optional strings may legitimately be empty. */
const optStr = (v: unknown, d: string) => (typeof v === 'string' ? v.trim() : d);
const num = (v: unknown, d: number, min: number, max: number) =>
  typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? v : d;
const int = (v: unknown, d: number, min: number, max: number) =>
  Number.isInteger(v) ? num(v, d, min, max) : d;

/**
 * Coerce a stored `environment` object into a complete one. Anything missing
 * or out of range falls back to its default, field by field, so one bad value
 * typed into the DataStore Management app can't take the whole app down.
 */
export function normaliseEnvironment(raw: unknown): EnvironmentSettings {
  const s = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const b = s.basemaps && typeof s.basemaps === 'object' ? (s.basemaps as Record<string, unknown>) : {};
  const d = DEFAULT_ENVIRONMENT;
  const db = d.basemaps;
  const basemapId = str(b.defaultBasemapId, db.defaultBasemapId);
  return {
    appTitle: str(s.appTitle, d.appTitle),
    defaultMapProgramId: optStr(s.defaultMapProgramId, d.defaultMapProgramId),

    settlementItemsUrl: str(s.settlementItemsUrl, d.settlementItemsUrl),
    settlementNamesFeatureServerUrl: str(s.settlementNamesFeatureServerUrl, d.settlementNamesFeatureServerUrl),
    grid3ExtentsFeatureServerUrl: str(s.grid3ExtentsFeatureServerUrl, d.grid3ExtentsFeatureServerUrl),

    settlementPageSize: int(s.settlementPageSize, d.settlementPageSize, 100, 100_000),
    settlementMaxPages: int(s.settlementMaxPages, d.settlementMaxPages, 1, 1000),
    settlementConcurrency: int(s.settlementConcurrency, d.settlementConcurrency, 1, 16),
    featureServerPageSize: int(s.featureServerPageSize, d.featureServerPageSize, 100, 50_000),
    nameQueryChunkSize: int(s.nameQueryChunkSize, d.nameQueryChunkSize, 1, 1000),
    outreachBufferMeters: num(s.outreachBufferMeters, d.outreachBufferMeters, 1, 50_000),
    contextBufferMeters: num(s.contextBufferMeters, d.contextBufferMeters, 1, 50_000),

    mapCenterLng: num(s.mapCenterLng, d.mapCenterLng, -180, 180),
    mapCenterLat: num(s.mapCenterLat, d.mapCenterLat, -90, 90),
    mapZoom: num(s.mapZoom, d.mapZoom, 0, 22),
    basemaps: {
      osmTileUrl: str(b.osmTileUrl, db.osmTileUrl),
      osmAttribution: optStr(b.osmAttribution, db.osmAttribution),
      imageryTileUrl: str(b.imageryTileUrl, db.imageryTileUrl),
      imageryAttribution: optStr(b.imageryAttribution, db.imageryAttribution),
      glyphsUrl: str(b.glyphsUrl, db.glyphsUrl),
      defaultBasemapId: (BASEMAP_IDS as readonly string[]).includes(basemapId)
        ? basemapId
        : db.defaultBasemapId,
    },

    cacheMinutes: num(s.cacheMinutes, d.cacheMinutes, 0, 24 * 60),
  };
}

/**
 * Field paths whose current value is still the built-in default. The
 * Settings page uses it to point administrators at what they haven't
 * reviewed yet.
 */
export function defaultedFields(env: EnvironmentSettings): string[] {
  const out: string[] = [];
  const walk = (cur: any, def: any, prefix: string) => {
    for (const k of Object.keys(def)) {
      const path = prefix ? `${prefix}.${k}` : k;
      if (def[k] && typeof def[k] === 'object') walk(cur?.[k], def[k], path);
      else if (cur?.[k] === def[k]) out.push(path);
    }
  };
  walk(env, DEFAULT_ENVIRONMENT, '');
  return out;
}

/* ---- runtime holder ---------------------------------------------------------- */

let active: EnvironmentSettings = DEFAULT_ENVIRONMENT;

/** The environment in effect right now (defaults until settings have loaded). */
export const getEnvironment = (): EnvironmentSettings => active;

/** Install a new environment. Called by readSettings / writeSettings. */
export function applyEnvironment(env: EnvironmentSettings) {
  active = env;
}

/** Cache lifetime in milliseconds, for React Query `staleTime`. */
export const cacheMs = () => active.cacheMinutes * 60_000;

/** Initial map centre as maplibre expects it. */
export const mapCenter = (): [number, number] => [active.mapCenterLng, active.mapCenterLat];
