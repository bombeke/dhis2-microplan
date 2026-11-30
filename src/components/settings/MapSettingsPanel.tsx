import React from 'react';
import { SwitchField } from '@dhis2/ui';
import type { MapSettings } from '../../lib/microplanSettings';

/**
 * Settings → Map: which microplans the Map page draws.
 *
 * Off (the default), the map shows the most recently updated microplan for
 * the selected programme and org unit, whatever its status — drafts included.
 * On, only approved microplans are drawn, so the settlements and out-of-bounds
 * flags always come from a reviewed plan.
 */
export const MapSettingsPanel: React.FC<{
  value: MapSettings;
  onChange: (v: MapSettings) => void;
  disabled?: boolean;
}> = ({ value, onChange, disabled }) => (
  <div className="flex max-w-3xl flex-col gap-4">
    <div className="flex flex-col gap-1">
      <h4 className="m-0 text-[14px] font-semibold text-ink">Microplans on the map</h4>
      <p className="m-0 text-[13px] text-muted">
        The map draws the outreach settlements of one microplan — the most recently updated one for the
        selected programme and org unit — and flags visits outside them.
      </p>
    </div>
    <SwitchField
      label="Only show approved microplans on the map"
      helpText={
        value.approvedPlansOnly
          ? 'On: drafts, sent-back plans and plans awaiting review are ignored; the latest approved plan is shown.'
          : 'Off: the latest microplan is shown whatever its status, including drafts.'
      }
      checked={value.approvedPlansOnly}
      disabled={disabled}
      onChange={({ checked }: { checked: boolean }) => onChange({ ...value, approvedPlansOnly: checked })}
    />
  </div>
);
