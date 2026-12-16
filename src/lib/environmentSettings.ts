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

/**
 * Attribute (column) names of the ArcGIS settlement-names FeatureServer layer.
 * They are used in the `where` clause (inside UPPER(...)), in `outFields` and
 * in `orderByFields`, so a layer with different column names can be used
 * without a code change.
 */
export interface FeatureServerFields {
  /** settlement name, e.g. set_name */
  name: string;
  /** ward name, e.g. wardname */
  ward: string;
  /** LGA name, e.g. lganame */
  lga: string;
  /** state name, e.g. statename */
  state: string;
  /** unique settlement id, e.g. set_id */
  id: string;
  /** orderByFields for stable paging, e.g. "set_id" or "set_id ASC" */
  orderBy: string;
}

/**
 * Attribute names of the GRID3 settlement-extents FeatureServer layer,
 * requested in `outFields` and read into each settlement block.
 */
export interface Grid3Fields {
  /** unique block id, e.g. block_id */
  id: string;
  /** extent type ("Built-up Area" | "Small Settlement Area"), e.g. extent_type */
  extentType: string;
  /** block area in m², e.g. block_area_sqm */
  area: string;
  /** composite settlement class, e.g. composite_class */
  compositeClass: string;
}

/**
 * Column names of the settlement register (pg_featureserv). Used in its CQL
 * filters and `properties` lists by the map's name lookups, Manage
 * Settlements (settlementRegistry) and the Create Microplan settlement picker
 * (settlementCatalog).
 */
export interface RegisterFields {
  /** unique settlement id, e.g. id */
  id: string;
  /** settlement name, e.g. settlement */
  name: string;
  /** ward name, e.g. ward */
  ward: string;
  /** LGA name, e.g. lga */
  lga: string;
  /** state name, e.g. state */
  state: string;
  /** household count, e.g. households */
  households: string;
  /** WGS84 latitude, e.g. latitude */
  latitude: string;
  /** WGS84 longitude, e.g. longitude */
  longitude: string;
  /** where the coordinate came from, e.g. source */
  source: string;
}

/**
 * Copy the configured register columns onto the property names the app reads
 * (id, settlement, ward, lga, state, households, latitude, longitude, source),
 * so renaming a column changes only the request, not the code reading rows.
 */
export function canonicalRegisterProps(
  props: Record<string, unknown>,
  f: RegisterFields
): Record<string, unknown> {
  const out = { ...props };
  const copy = (to: string, from: string) => {
    if (props[from] !== undefined) out[to] = props[from];
  };
  copy('id', f.id);
  copy('settlement', f.name);
  copy('ward', f.ward);
  copy('lga', f.lga);
  copy('state', f.state);
  copy('households', f.households);
  copy('latitude', f.latitude);
  copy('longitude', f.longitude);
  copy('source', f.source);
  return out;
}

/** A pg_featureserv `properties` list of the given register columns. */
export const registerProperties = (f: RegisterFields, keys: (keyof RegisterFields)[]) =>
  Array.from(new Set(keys.map((k) => f[k]))).join(',');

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
  /** column names of the settlement-names FeatureServer layer */
  featureServerFields: FeatureServerFields;
  /** column names of the settlement register used for name lookups */
  registerFields: RegisterFields;
  /** attribute names of the GRID3 settlement-extents layer */
  grid3Fields: Grid3Fields;
  /** Upper bound on GRID3 pages fetched for one org unit (runaway guard). */
  grid3MaxPages: number;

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

  settlementItemsUrl: 'https://geoservice.nataaha.com/collections/public.microplan_locations/items.json',
  settlementNamesFeatureServerUrl:
    'https://services3.arcgis.com/BU6Aadhn6tbBEdyk/arcgis/rest/services/Settlements_in_Nigeria/FeatureServer/0',
  grid3ExtentsFeatureServerUrl:
    'https://services3.arcgis.com/BU6Aadhn6tbBEdyk/arcgis/rest/services/GRID3_NGA_settlement_extents_v4_0/FeatureServer/0',
  featureServerFields: {
    name: 'set_name',
    ward: 'wardname',
    lga: 'lganame',
    state: 'statename',
    id: 'set_id',
    orderBy: 'set_id',
  },
  registerFields: {
    id: 'id',
    name: 'settlement',
    ward: 'ward',
    lga: 'lga',
    state: 'state',
    households: 'households',
    latitude: 'latitude',
    longitude: 'longitude',
    source: 'source',
  },
  grid3Fields: {
    id: 'block_id',
    extentType: 'extent_type',
    area: 'block_area_sqm',
    compositeClass: 'composite_class',
  },
  grid3MaxPages: 10,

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
 * Field names go straight into SQL / CQL, so only plain identifiers
 * (optionally dotted) are accepted; anything else falls back to the default.
 */
export const FIELD_NAME_RE = /^[A-Za-z_][A-Za-z0-9_.]*$/;
/** orderByFields: a comma-separated list of identifiers, each optionally ASC/DESC. */
export const ORDER_BY_RE = /^[A-Za-z_][A-Za-z0-9_.]*( (ASC|DESC))?(, ?[A-Za-z_][A-Za-z0-9_.]*( (ASC|DESC))?)*$/i;

const field = (v: unknown, d: string, re: RegExp = FIELD_NAME_RE) =>
  typeof v === 'string' && re.test(v.trim()) ? v.trim() : d;
const obj = (v: unknown) => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {});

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
  const fs = obj(s.featureServerFields);
  const dfs = d.featureServerFields;
  const rf = obj(s.registerFields);
  const drf = d.registerFields;
  const gf = obj(s.grid3Fields);
  const dgf = d.grid3Fields;
  const basemapId = str(b.defaultBasemapId, db.defaultBasemapId);
  return {
    appTitle: str(s.appTitle, d.appTitle),
    defaultMapProgramId: optStr(s.defaultMapProgramId, d.defaultMapProgramId),

    settlementItemsUrl: str(s.settlementItemsUrl, d.settlementItemsUrl),
    settlementNamesFeatureServerUrl: str(s.settlementNamesFeatureServerUrl, d.settlementNamesFeatureServerUrl),
    grid3ExtentsFeatureServerUrl: str(s.grid3ExtentsFeatureServerUrl, d.grid3ExtentsFeatureServerUrl),
    featureServerFields: {
      name: field(fs.name, dfs.name),
      ward: field(fs.ward, dfs.ward),
      lga: field(fs.lga, dfs.lga),
      state: field(fs.state, dfs.state),
      id: field(fs.id, dfs.id),
      orderBy: field(fs.orderBy, dfs.orderBy, ORDER_BY_RE),
    },
    registerFields: {
      id: field(rf.id, drf.id),
      name: field(rf.name, drf.name),
      ward: field(rf.ward, drf.ward),
      lga: field(rf.lga, drf.lga),
      state: field(rf.state, drf.state),
      households: field(rf.households, drf.households),
      latitude: field(rf.latitude, drf.latitude),
      longitude: field(rf.longitude, drf.longitude),
      source: field(rf.source, drf.source),
    },
    grid3Fields: {
      id: field(gf.id, dgf.id),
      extentType: field(gf.extentType, dgf.extentType),
      area: field(gf.area, dgf.area),
      compositeClass: field(gf.compositeClass, dgf.compositeClass),
    },
    grid3MaxPages: int(s.grid3MaxPages, d.grid3MaxPages, 1, 1000),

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

/** A fresh copy of the defaults (nested groups included), safe to edit. */
export const defaultEnvironment = (): EnvironmentSettings => ({
  ...DEFAULT_ENVIRONMENT,
  featureServerFields: { ...DEFAULT_ENVIRONMENT.featureServerFields },
  registerFields: { ...DEFAULT_ENVIRONMENT.registerFields },
  grid3Fields: { ...DEFAULT_ENVIRONMENT.grid3Fields },
  basemaps: { ...DEFAULT_ENVIRONMENT.basemaps },
});

/* ---- runtime holder ---------------------------------------------------------- */

let active: EnvironmentSettings = DEFAULT_ENVIRONMENT;
let activeFingerprint = JSON.stringify(DEFAULT_ENVIRONMENT);

type EnvironmentListener = (env: EnvironmentSettings, previous: EnvironmentSettings) => void;
const listeners = new Set<EnvironmentListener>();

/** The environment in effect right now (defaults until settings have loaded). */
export const getEnvironment = (): EnvironmentSettings => active;

/**
 * Install a new environment. Called by readSettings / writeSettings, so it
 * runs both when this session saves the settings and when a refetch brings in
 * a change someone else saved.
 *
 * Listeners hear about a *changed* environment only. Results already fetched
 * with the old service URLs, field names or limits are cached under keys that
 * don't carry those values, so a listener (App.tsx) has to drop them.
 */
export function applyEnvironment(env: EnvironmentSettings) {
  const fingerprint = JSON.stringify(env);
  if (fingerprint === activeFingerprint) return;
  const previous = active;
  active = env;
  activeFingerprint = fingerprint;
  for (const listener of listeners) listener(env, previous);
}

/** Be told whenever the environment in effect changes. Returns an unsubscribe. */
export function onEnvironmentChange(listener: EnvironmentListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Cache lifetime in milliseconds, for React Query `staleTime`. */
export const cacheMs = () => active.cacheMinutes * 60_000;

/** Initial map centre as maplibre expects it. */
export const mapCenter = (): [number, number] => [active.mapCenterLng, active.mapCenterLat];
