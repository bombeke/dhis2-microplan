import React, { useState } from 'react';
import { useDataEngine } from '@dhis2/app-runtime';
import { useQueryClient } from '@tanstack/react-query';
import { parseUpload, splitSettlementCell } from '../lib/ingest';
import { useCurrentUser } from '../hooks/useMicroplans';
import { formatDate, periodGenerator } from '../lib/periods';
import { OrgUnitPicker } from '../components/OrgUnitPicker';
import { ProgramSelect } from '../components/ProgramSelect';
import { usePrograms } from '../hooks/usePrograms';
import { createdPlanId, loadCreatedPlan, saveCreatedPlan } from '../lib/createdPlanStore';
import {
  buildImportedRows,
  importPeriod,
  mergeImportedRows,
  teamsFromSheetRows,
} from '../lib/planImport';
import { periodLabel } from '../lib/planSchedule';
import type { MicroplanRow } from '../types';

/**
 * Dedicated upload page. Flow:
 *   pick file → parse (CSV/Excel) → choose programme + month + org unit →
 *   resolve teams, facilities and settlements → save as a Create Microplan plan.
 *
 * The sheet is converted into the Create Microplan structure (see
 * planImport.ts) and written to dataStore/microplan/created:<program>_<orgUnit>_<period>:
 * one row per facility × user, settlements per dated week column. If a plan
 * for the same programme, org unit and month exists, the sheet's rows replace
 * that plan's rows for the same facility and user and are added alongside the
 * rest — unless the plan is in review or approved, which refuses the upload.
 * The result opens like any other plan on the Create Microplan page and on the
 * map.
 */
export const UploadPage: React.FC = () => {
  const engine = useDataEngine();
  const qc = useQueryClient();
  const user = useCurrentUser();

  const [rows, setRows] = useState<MicroplanRow[] | null>(null);
  const [fileName, setFileName] = useState('');
  const periods = periodGenerator();
  const thisMonth = importPeriod('', new Date());
  const [period, setPeriod] = useState(
    periods.some((p: any) => p.iso === thisMonth) ? thisMonth : (periods[0] as any)?.iso ?? thisMonth
  );
  const [programId, setProgramId] = useState<string | null>(null);
  const [orgUnit, setOrgUnit] = useState<{ id: string; name: string; level: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const { data: programs = [] } = usePrograms();

  const onFile = async (file?: File) => {
    if (!file) return;
    setFileName(`${file.name}_${formatDate(new Date())}`);
    setStatus('Parsing…');
    try {
      const parsed = await parseUpload(file);
      setRows(parsed);
      setStatus(`${parsed.length} rows parsed.`);
    } catch (e: any) {
      setStatus(`Parse failed: ${e.message}`);
    }
  };

  const onSave = async () => {
    if (!rows || !user || !orgUnit || !programId) return;
    setBusy(true);
    try {
      const pe = importPeriod(period, new Date());
      const id = createdPlanId(programId, orgUnit.id, pe);
      const existing = await loadCreatedPlan(engine as any, id);

      setStatus('Matching teams, facilities and settlements…');
      const imported = await buildImportedRows(engine as any, teamsFromSheetRows(rows), {
        programId,
        orgUnitId: orgUnit.id,
        source: 'upload',
        fileName,
      });
      const now = new Date().toISOString();
      const me = { id: user.id, username: user.username, name: user.name };
      const merged = mergeImportedRows(
        existing,
        imported,
        {
          id,
          programId,
          programName: programs.find((p) => p.id === programId)?.name ?? '',
          orgUnitId: orgUnit.id,
          orgUnitName: orgUnit.name,
          period: pe,
          by: me,
          at: now,
          source: { kind: 'upload', fileName, importedAt: now, importedBy: me },
        },
        'replace'
      );

      setStatus('Saving to DHIS2 dataStore…');
      await saveCreatedPlan(engine as any, merged.plan, { expectedUpdatedAt: existing?.updatedAt ?? null });
      qc.setQueryData(['created-plan', id], merged.plan);
      qc.invalidateQueries({ queryKey: ['created-plan-index'] });

      const st = imported.stats;
      const notes = [
        st.unmatchedUsers.length && `${st.unmatchedUsers.length} team code(s) not found as DHIS2 users (rows left unassigned)`,
        st.unmatchedFacilities.length && `${st.unmatchedFacilities.length} facility name(s) not found under ${orgUnit.name}`,
        st.unresolvedSettlements && `${st.unresolvedSettlements} settlement name(s) not found in the register (kept by name)`,
      ].filter(Boolean);
      setStatus(
        `Saved to the microplan for ${orgUnit.name}, ${periodLabel(pe)}: ${merged.added} row(s) added` +
          (merged.replaced ? `, ${merged.replaced} replaced` : '') +
          '.' +
          (notes.length ? ` Note: ${notes.join('; ')}.` : '')
      );
      setRows(null);
      setFileName('');
    } catch (e: any) {
      setStatus(`Save failed: ${e.message}`);
    } finally {
      setBusy(false);
    }
  };

  const canSave = !!rows && !!user && !!orgUnit && !!programId && !busy;

  return (
    <div className="page page--upload">
      <h2>Upload microplan</h2>
      <p className="page__lead">
        Upload a CSV/Excel microplan, tag it with a programme, month and
        organisation unit, and save it to DHIS2 as a microplan you can open and
        edit on the Create Microplan page.
      </p>

      <div
        className="upload upload--lg"
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          onFile(e.dataTransfer.files[0]);
        }}
      >
        <input
          id="file"
          type="file"
          accept=".csv,.tsv,.xlsx,.xls"
          hidden
          onChange={(e) => onFile(e.target.files?.[0])}
        />
        <label htmlFor="file" className="upload__hit">
          <strong>{fileName || 'Choose or drop a file'}</strong>
          <span>CSV / Excel — settlement, team code, ward, state, facility, weeks 1–5</span>
        </label>
      </div>

      {rows && (
        <div className="upload__meta">
          <div className="field">
            <label>Activity / program <span className="req">*</span></label>
            <ProgramSelect
              value={programId}
              onChange={setProgramId}
              allLabel="Select a program…"
            />
            <small className="field__hint">
              Every upload must be linked to a DHIS2 program (activity).
            </small>
          </div>

          <div className="field">
            <label>Month</label>
            <select value={period} onChange={(e) => setPeriod(e.target.value)}>
              {periods.map((p) => (
                <option key={p.id} value={p.iso}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>

          <div className="field">
            <label>Organisation unit</label>
            <OrgUnitPicker value={orgUnit} onChange={setOrgUnit} />
          </div>

          <PreviewTable rows={rows} />
        </div>
      )}

      <div className="upload__actions">
        <button className="btn btn--primary" disabled={!canSave} onClick={onSave}>
          {busy ? 'Saving…' : 'Save microplan'}
        </button>
        {status && <span className="upload__status">{status}</span>}
        {rows && !programId && !status && (
          <span className="upload__status upload__status--warn">
            Select a program to enable saving.
          </span>
        )}
      </div>
    </div>
  );
};

const PreviewTable: React.FC<{ rows: MicroplanRow[] }> = ({ rows }) => (
  <div className="preview">
    <div className="preview__head">Preview · first {Math.min(rows.length, 8)} of {rows.length}</div>
    <table>
      <thead>
        <tr>
          <th>Team</th><th>State</th><th>LGA</th><th>Ward</th><th>Health Facility</th><th>Week 1</th><th>Week 2</th><th>Week 3</th><th>Week 4</th><th>Week 5</th>
        </tr>
      </thead>
      <tbody>
        {rows.slice(0, 8).map((r, i) => {
          const cells: [number, string][] = [
            [1, r.week1], [2, r.week2], [3, r.week3], [4, r.week4], [5, r.week5],
          ];
          const wks = cells
            .map(([n, cell]) => {
              const count = splitSettlementCell(cell).length;
              return count ? `W${n}:${count}` : null;
            })
            .filter(Boolean)
            .join(' · ');
          return (
            <tr key={i}>
              <td>{r.teamCode}</td><td>{r.state}</td><td>{r.lga}</td><td>{r.ward}</td>
              <td>{r.facilityName}</td><td>{r.week1 || ''}</td><td>{r.week2 || ''}</td><td>{r.week3 || ''}</td><td>{r.week4 || ''}</td><td>{r.week5 || ''}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  </div>
);
