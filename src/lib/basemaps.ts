import type maplibregl from 'maplibre-gl';
import { getEnvironment } from './environmentSettings';

/**
 * Basemap registry — mirrors the default basemap choices offered by the DHIS2
 * Maps web app (OSM, OSM Light, OSM Dark, Bing-style imagery via Esri, plus a
 * "none" option). Each entry maps to a raster tile config the maplibre-gl
 * engine understands. Deployments can extend this list (e.g. with org-specific
 * WMS layers) without touching the map component.
 */
export interface Basemap {
  id: string;
  name: string;
  // tileLayer config passed straight to map.createLayer({ type: 'tileLayer', ... })
  config: {
    url: string;
    attribution?: string;
    subdomains?: string[];
    maxZoom?: number;
  } | null; // null = no basemap
  thumbnailColor: string; // small swatch in the picker
}

/**
 * The basemap list, built from Settings → Environment so a deployment can
 * point at its own tile servers. Built on each call (it is five objects) so a
 * saved settings change shows up without a reload.
 */
export function getBasemaps(): Basemap[] {
  const b = getEnvironment().basemaps;
  const osm = (id: string, name: string, thumbnailColor: string): Basemap => ({
    id,
    name,
    config: { url: b.osmTileUrl, attribution: b.osmAttribution, subdomains: ['a', 'b', 'c'], maxZoom: 19 },
    thumbnailColor,
  });
  return [
    osm('osmLight', 'OSM Light', '#e8e8e8'),
    osm('osm', 'OSM Standard', '#aadaa0'),
    osm('osmDark', 'OSM Dark', '#1b232d'),
    {
      id: 'imagery',
      name: 'Satellite imagery',
      config: { url: b.imageryTileUrl, attribution: b.imageryAttribution, maxZoom: 19 },
      thumbnailColor: '#3b5e3a',
    },
    { id: 'none', name: 'No basemap', config: null, thumbnailColor: '#0b1014' },
  ];
}

/** The basemap the map opens with, from Settings → Environment. */
export const defaultBasemapId = () => getEnvironment().basemaps.defaultBasemapId;

/** Look up a basemap; an empty or unknown id means the configured default. */
export const getBasemap = (id: string): Basemap => {
  const all = getBasemaps();
  return (
    all.find((b) => b.id === id) ?? all.find((b) => b.id === defaultBasemapId()) ?? all[0]
  );
};

/**
 * Overlay layer toggles. These mirror the thematic/event/boundary layer
 * families in the Maps app; in this app they switch which of the microplan
 * overlays render.
 */
export interface OverlayToggles {
  settlements: boolean; // geoJson polygons
  points: boolean; // donutCluster tracker/event points
  flagged: boolean; // out-of-bounds points
  boundaries: boolean; // org-unit boundary context
  // Settlement boundaries resolved from the geoservice (team + user week
  // settlements) and the GRID3 extents. Toggling this draws/hides those
  // boundary outlines + fills without a refetch.
  settlementBoundaries: boolean;
}

export const DEFAULT_OVERLAYS: OverlayToggles = {
  settlements: false,
  points: true,
  flagged: true,
  boundaries: true,
  settlementBoundaries: true,
};

/** Build the basemap style object for maplibre from our Basemap config. */
export function basemapStyle(basemap?: Basemap): maplibregl.StyleSpecification {
  const cfg = basemap?.config;
  const sources: maplibregl.StyleSpecification['sources'] = {};
  const layers: maplibregl.LayerSpecification[] = [];
  if (cfg) {
    const tiles = (cfg.subdomains?.length ? cfg.subdomains : ['a', 'b', 'c']).map((s) =>
      cfg.url.replace('{s}', s)
    );
    sources.basemap = {
      type: 'raster',
      tiles,
      tileSize: 256,
      attribution: cfg.attribution ?? '',
      maxzoom: cfg.maxZoom ?? 19,
    };
    layers.push({ id: 'basemap', type: 'raster', source: 'basemap' });
  }
  return {
    version: 8,
    glyphs: getEnvironment().basemaps.glyphsUrl,
    sources,
    layers: layers.length
      ? layers
      : [{ id: 'bg', type: 'background', paint: { 'background-color': '#eef2f6' } }],
  };
}
