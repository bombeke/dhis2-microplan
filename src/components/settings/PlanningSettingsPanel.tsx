import React from 'react';
import { SwitchField } from '@dhis2/ui';
import type { PlanningSettings } from '../../lib/microplanSettings';

/**
 * Settings → Create Microplan: who a plan row can be assigned to.
 *
 * Off (the default), the "Assigned to" dropdown lists only the users whose
 * capture org unit is that row's facility — the people who actually work
 * there. On, it lists everyone assigned at or below the org unit the plan is
 * for, with the facility's own users first, for deployments where teams cover
 * facilities other than their own.
 */
export const PlanningSettingsPanel: React.FC<{
  value: PlanningSettings;
  onChange: (v: PlanningSettings) => void;
  disabled?: boolean;
}> = ({ value, onChange, disabled }) => (
  <div className="flex max-w-3xl flex-col gap-3">
    <div className="flex flex-col gap-1">
      <h4 className="m-0 text-[14px] font-semibold text-ink">Assigning rows</h4>
      <p className="m-0 text-[13px] text-muted">
        On the Create Microplan page each row is assigned to a user, whose username becomes the row’s team code.
        Choose who can be picked.
      </p>
    </div>
    <SwitchField
      label="Allow assigning any user under the selected org unit"
      helpText={
        value.assignAnyUserInOrgUnit
          ? 'On: the dropdown lists everyone assigned at or below the plan’s org unit; the facility’s own users come first.'
          : 'Off: the dropdown lists only the users assigned to that row’s facility in DHIS2.'
      }
      checked={value.assignAnyUserInOrgUnit}
      disabled={disabled}
      onChange={({ checked }: { checked: boolean }) => onChange({ ...value, assignAnyUserInOrgUnit: checked })}
    />
  </div>
);
