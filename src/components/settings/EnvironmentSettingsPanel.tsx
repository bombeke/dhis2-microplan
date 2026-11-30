import React, { useMemo } from 'react';
import {
  Button,
  InputField,
  NoticeBox,
  SingleSelectField,
  SingleSelectOption,
} from '@dhis2/ui';
import {
  BASEMAP_IDS,
  DEFAULT_ENVIRONMENT,
  defaultedFields,
  type BasemapUrls,
  type EnvironmentSettings,
} from '../../lib/environmentSettings';
import { cn } from '../../lib/ui';
import { usePrograms } from '../../hooks/usePrograms';

/**
 * Settings → Environment: the deployment-specific values that used to be
 * constants in the code — service URLs, map defaults, paging limits and cache
 * lifetimes.
 *
 * Each field shows a "default" tag while it still holds the built-in value, and
 * the panel asks the administrator to confirm the values for their deployment:
 * the defaults point at one particular deployment's services and are a
 * starting point, not a recommendation.
 *
 * Built only from @dhis2/ui form controls (InputField, SingleSelectField,
 * Button, NoticeBox); Tailwind classes are used for layout alone.
 */

type TopKey = Exclude<keyof EnvironmentSettings, 'basemaps'>;

interface FieldDef {
  key: string; // path, e.g. "settlementItemsUrl" or "basemaps.glyphsUrl"
  label: string;
  hint: string;
  kind: 'url' | 'text' | 'number';
  step?: number;
  optional?: boolean;
}

const SECTIONS: { title: string; body: string; fields: FieldDef[] }[] = [
  {
    title: 'General',
    body: 'How the app names itself, and which program the map shows before one is picked.',
    fields: [
      { key: 'appTitle', label: 'App title', hint: 'Used in messages that name the app.', kind: 'text' },
    ],
  },
  {
    title: 'Settlement services',
    body: 'Where settlements are looked up. The register is a pg_featureserv collection (items.json); the other two are ArcGIS FeatureServer layers.',
    fields: [
      {
        key: 'settlementItemsUrl',
        label: 'Settlement register items URL',
        hint: 'Used by Manage Settlements, Create Microplan and the outreach settlements on the map.',
        kind: 'url',
      },
      {
        key: 'settlementNamesFeatureServerUrl',
        label: 'Settlement names FeatureServer layer',
        hint: 'Named settlement points, used for the state-wide settlement context on the map.',
        kind: 'url',
      },
      {
        key: 'grid3ExtentsFeatureServerUrl',
        label: 'GRID3 settlement extents FeatureServer layer',
        hint: 'Settlement extent polygons, queried by org-unit bounding box.',
        kind: 'url',
      },
    ],
  },
  {
    title: 'Paging and limits',
    body: 'How much is requested at a time. Lower these if a service times out or caps its responses.',
    fields: [
      { key: 'settlementPageSize', label: 'Register page size', hint: 'Rows per register request.', kind: 'number' },
      { key: 'settlementMaxPages', label: 'Register page limit', hint: 'Stops a runaway fetch after this many pages.', kind: 'number' },
      { key: 'settlementConcurrency', label: 'Register parallel requests', hint: 'Pages fetched at the same time.', kind: 'number' },
      { key: 'featureServerPageSize', label: 'FeatureServer page size', hint: 'Rows per ArcGIS request.', kind: 'number' },
      { key: 'nameQueryChunkSize', label: 'Names per lookup', hint: 'Settlement names sent in one lookup request.', kind: 'number' },
      { key: 'outreachBufferMeters', label: 'Outreach settlement radius (m)', hint: 'Size of the area drawn around an outreach settlement point.', kind: 'number' },
      { key: 'contextBufferMeters', label: 'Context settlement radius (m)', hint: 'Size of the area drawn around a state-wide settlement point.', kind: 'number' },
      { key: 'cacheMinutes', label: 'Cache time (minutes)', hint: 'How long metadata and settlement lookups are reused before being fetched again.', kind: 'number' },
    ],
  },
  {
    title: 'Map',
    body: 'Where the maps open and which tile servers they draw from.',
    fields: [
      { key: 'mapCenterLat', label: 'Initial centre latitude', hint: 'Decimal degrees, −90 to 90.', kind: 'number', step: 0.0001 },
      { key: 'mapCenterLng', label: 'Initial centre longitude', hint: 'Decimal degrees, −180 to 180.', kind: 'number', step: 0.0001 },
      { key: 'mapZoom', label: 'Initial zoom', hint: '0 (world) to 22.', kind: 'number', step: 0.1 },
      { key: 'basemaps.osmTileUrl', label: 'Street map tile URL', hint: 'XYZ template; {s} is replaced by a, b or c.', kind: 'url' },
      { key: 'basemaps.osmAttribution', label: 'Street map attribution', hint: 'Shown in the map corner.', kind: 'text', optional: true },
      { key: 'basemaps.imageryTileUrl', label: 'Satellite tile URL', hint: 'XYZ template for the imagery basemap.', kind: 'url' },
      { key: 'basemaps.imageryAttribution', label: 'Satellite attribution', hint: 'Shown in the map corner.', kind: 'text', optional: true },
      { key: 'basemaps.glyphsUrl', label: 'Map font (glyphs) URL', hint: 'Needed for any text drawn on the map, such as cluster counts.', kind: 'url' },
    ],
  },
];

const get = (env: EnvironmentSettings, path: string): string | number => {
  const [a, b] = path.split('.');
  return b ? (env.basemaps as any)[b] : (env as any)[a];
};

const setPath = (env: EnvironmentSettings, path: string, v: string | number): EnvironmentSettings => {
  const [a, b] = path.split('.');
  if (b) return { ...env, basemaps: { ...env.basemaps, [b as keyof BasemapUrls]: v } };
  return { ...env, [a as TopKey]: v };
};

const urlOk = (v: string) => /^(https?:\/\/|\/)/i.test(v.trim());

/** @dhis2/ui selects can't hold an empty-string value, so "no program" gets a sentinel. */
const NO_PROGRAM = '__none__';

const BASEMAP_LABEL: Record<string, string> = {
  osmLight: 'OSM Light',
  osm: 'OSM Standard',
  osmDark: 'OSM Dark',
  imagery: 'Satellite imagery',
  none: 'No basemap',
};

const withDefaultMark = (label: string, isDefault: boolean) => (isDefault ? `${label} (default)` : label);

const Section: React.FC<{ title: string; body: string; children: React.ReactNode }> = ({ title, body, children }) => (
  <section className="flex flex-col gap-3">
    <div className="flex flex-col gap-1">
      <h4 className="m-0 text-[14px] font-semibold text-ink">{title}</h4>
      <p className="m-0 text-[13px] text-muted">{body}</p>
    </div>
    {children}
  </section>
);

/**
 * The default map program, picked by name and stored by UID. The configured
 * value is always the selected option: "No default program" when empty (the
 * built-in default), and a placeholder entry when the stored UID is not among
 * the programs this user can see, so the saved value is never silently lost.
 */
const ProgramSelect: React.FC<{
  value: string;
  isDefault: boolean;
  onChange: (uid: string) => void;
  disabled?: boolean;
}> = ({ value, isDefault, onChange, disabled }) => {
  const { data: programs = [], isLoading, error } = usePrograms();
  const known = !value || programs.some((p) => p.id === value);
  return (
    <SingleSelectField
      label={withDefaultMark('Default map program', isDefault)}
      helpText={
        value
          ? `Drawn on the map when no program is chosen in the map filter. Saved as UID ${value}.`
          : 'Drawn on the map when no program is chosen in the map filter.'
      }
      selected={value || NO_PROGRAM}
      onChange={({ selected }: { selected: string }) => onChange(selected === NO_PROGRAM ? '' : selected)}
      filterable
      noMatchText="No program matches"
      loading={isLoading}
      disabled={disabled}
      error={!!error}
      validationText={error ? `Couldn't load programs: ${(error as Error).message}` : undefined}
    >
      <SingleSelectOption value={NO_PROGRAM} label="No default program" />
      {!known && <SingleSelectOption value={value} label={`Unknown program (${value})`} />}
      {programs.map((p) => (
        <SingleSelectOption key={p.id} value={p.id} label={p.name} />
      ))}
    </SingleSelectField>
  );
};

export const EnvironmentSettingsPanel: React.FC<{
  value: EnvironmentSettings;
  reviewedAt: string;
  onChange: (v: EnvironmentSettings) => void;
  onConfirm: () => void;
  disabled?: boolean;
}> = ({ value, reviewedAt, onChange, onConfirm, disabled }) => {
  const defaulted = useMemo(() => new Set(defaultedFields(value)), [value]);

  const renderField = (f: FieldDef) => {
    const v = get(value, f.key);
    const ok =
      f.kind === 'url'
        ? urlOk(String(v))
        : f.kind === 'text'
          ? f.optional || String(v).trim().length > 0
          : true;
    return (
      <InputField
        key={f.key}
        label={withDefaultMark(f.label, defaulted.has(f.key))}
        type={f.kind === 'number' ? 'number' : f.kind === 'url' ? 'url' : 'text'}
        step={f.kind === 'number' ? String(f.step ?? 1) : undefined}
        value={String(v)}
        placeholder={String(get(DEFAULT_ENVIRONMENT, f.key))}
        helpText={f.hint}
        error={!ok}
        validationText={
          ok ? undefined : f.kind === 'url' ? 'Must start with http://, https:// or /' : 'Required'
        }
        disabled={disabled}
        onChange={({ value: next }: { value?: string }) =>
          onChange(
            setPath(
              value,
              f.key,
              f.kind === 'number'
                ? !next
                  ? (get(DEFAULT_ENVIRONMENT, f.key) as number)
                  : Number(next)
                : next ?? ''
            )
          )
        }
      />
    );
  };

  const anyDefaultService = ['settlementItemsUrl', 'settlementNamesFeatureServerUrl', 'grid3ExtentsFeatureServerUrl'].some(
    (k) => defaulted.has(k)
  );
  const allDefault = JSON.stringify(value) === JSON.stringify(DEFAULT_ENVIRONMENT);
  const byTitle = (t: string) => SECTIONS.find((s) => s.title === t)!;

  return (
    <div className="flex max-w-3xl flex-col gap-6">
      {!reviewedAt ? (
        <NoticeBox warning title="These values are the built-in defaults and haven’t been confirmed for this deployment">
          <div className="flex flex-col gap-2">
            <span>
              Change any that don’t fit — in particular the service URLs and the map centre — then confirm and save.
              {anyDefaultService && ' The settlement services still point at the defaults.'}
            </span>
            <div>
              <Button small disabled={disabled} onClick={onConfirm}>
                Confirm these values
              </Button>
            </div>
          </div>
        </NoticeBox>
      ) : (
        <p className="m-0 text-[12.5px] text-muted">
          Confirmed {new Date(reviewedAt).toLocaleString()}. {defaulted.size} of the values below are still the built-in
          defaults.
        </p>
      )}

      {SECTIONS.map((s) => (
        <Section key={s.title} title={s.title} body={s.body}>
          <div className={cn('grid gap-3', s.fields.every((f) => f.kind === 'number') && 'sm:grid-cols-2')}>
            {s.fields.map(renderField)}
            {s === byTitle('General') && (
              <ProgramSelect
                value={value.defaultMapProgramId}
                isDefault={defaulted.has('defaultMapProgramId')}
                onChange={(uid) => onChange({ ...value, defaultMapProgramId: uid })}
                disabled={disabled}
              />
            )}
            {s === byTitle('Map') && (
              <SingleSelectField
                label={withDefaultMark('Default basemap', defaulted.has('basemaps.defaultBasemapId'))}
                helpText="The basemap the map opens with."
                selected={value.basemaps.defaultBasemapId}
                onChange={({ selected }: { selected: string }) =>
                  onChange(setPath(value, 'basemaps.defaultBasemapId', selected))
                }
                disabled={disabled}
              >
                {BASEMAP_IDS.map((id) => (
                  <SingleSelectOption key={id} value={id} label={BASEMAP_LABEL[id] ?? id} />
                ))}
              </SingleSelectField>
            )}
          </div>
        </Section>
      ))}

      <div>
        <Button
          secondary
          disabled={disabled || allDefault}
          onClick={() => onChange({ ...DEFAULT_ENVIRONMENT, basemaps: { ...DEFAULT_ENVIRONMENT.basemaps } })}
        >
          Reset all to built-in defaults
        </Button>
      </div>
    </div>
  );
};
