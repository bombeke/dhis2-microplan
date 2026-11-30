// Core domain types shared across ingestion, search, mapping and flagging.

export type Coord = [number, number]; // [lng, lat] — GeoJSON order, always.

/** A row from the uploaded CSV/Excel microplan. */
export interface MicroplanRow {
  settlement: string; // "Nigeria settlements" column
  teamCode: string;
  ward: string;
  state: string;
  lga?: string;
  facilityName: string;
  week1: string;
  week2: string;
  week3: string;
  week4: string;
  week5: string;
}

/** Normalised settlement record after matching to a geometry source. */
export interface Settlement {
  id: string; // stable id (grid3 fid, orgUnit id, or hashed name)
  name: string;
  ward: string;
  wardId?: string;
  state: string;
  lga?: string;
  population?: number;
  /** settlement register id, when known — looked up by id instead of by name */
  registerId?: string;
  source: GeoSourceKind;
  geometry: GeoJSON.Polygon | GeoJSON.MultiPolygon;
  centroid: Coord;
  bbox?: GeoJSON.BBox;
}

/**
 * @deprecated Legacy uploaded-microplan structure, replaced by the Create Microplan structure (createdPlanStore.ts). Read only by the one-time upgrade (legacyMigration.ts); do not use in new code.
 *
 * A team's plan: which settlements it visits, and in which weeks.
 */
export interface TeamPlan {
  teamCode: string;
  ward: string;
  state: string;
  lga?: string;
  facilityName: string;
  // settlementId -> set of week numbers (1..5) in which the team visits it
  visits: Record<string, number[]>;
}

/** A data point pulled from tracker enrollments or program-stage events. */
export interface TrackerPoint {
  id: string;
  kind: 'enrollment' | 'event';
  programStage?: string;
  programStageName?: string;
  teamCode?: string;
  coordinate: Coord;
  name?: string;
  value?: number; // numeric metric rendered on the cluster
  attributes?: Record<string, string>;
  /** tracked entity behind the point, when analytics returned one */
  trackedEntity?: string;
  /** the enrollment the point was read from */
  enrollment?: string;
  /**
   * Key into the profile map (`CoordinateAnalyticsResult.profilesById`) — the
   * tracked entity id when there is one, otherwise the enrollment id. This is
   * what the map popup looks the entity's profile up by.
   */
  profileId?: string;
  orgUnitName?: string;
}

/** Result of evaluating a point against assigned settlement polygons. */
export interface FlagResult {
  point: TrackerPoint;
  inside: boolean;
  matchedSettlementId?: string;
  nearestSettlementId?: string;
  distanceMeters?: number; // to nearest assigned settlement when outside
}

export type GeoSourceKind = 'grid3' | 'pmtiles' | 'orgunit';

export interface GeoSourceConfig {
  kind: GeoSourceKind;
  label: string;
  // GRID3/ArcGIS FeatureServer layer URL
  arcgisUrl?: string;
  // PMTiles archive URL + source-layer name
  pmtilesUrl?: string;
  pmtilesSourceLayer?: string;
  // DHIS2 orgUnit level holding settlement geometry
  orgUnitLevel?: number;
}

export interface Dhis2Period {
  id: string; // e.g. LAST_MONTH, THIS_MONTH, 202506
  name: string;
  group?: string; // relative-period group: Daily, Weekly, Monthly, ... Yearly
}
