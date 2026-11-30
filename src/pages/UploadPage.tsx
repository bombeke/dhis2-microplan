import React, { useState } from 'react';
import { useDataEngine } from '@dhis2/app-runtime';
import { useQueryClient } from '@tanstack/react-query';
import { parseUpload, splitSettlementCell } from '../lib/ingest';
import { useCurrentUser } from '../hooks/useMicroplans';
import { formatDate, periodGenerator } from '../lib/periods';
import { OrgUnitPicker } from '../components/OrgUnitPicker';
import { ProgramSelect } from '../components/ProgramSelect';
import { usePrograms } from '../hooks/usePrograms';
import { Button, ButtonStrip, NoticeBox } from '@dhis2/ui';
import {
  createdPlanId,
  loadCreatedPlan,
  PlanConflictError,
  saveCreatedPlan,
  type CreatedPlan,
} from '../lib/createdPlanStore';
import { describeError, retryTransient } from '../lib/httpErrors';
import {
  buildImportedRows,
  ImportBlockedError,
  importPeriod,
  type ImportResult,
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
  const [notice, setNotice] = useState<{
    kind: 'error' | 'warning' | 'success';
    title: string;
    text: string;
    /** show "Try again" */
    retry: boolean;
    /** show "Save anyway, keeping names" */
    keepNames?: boolean;
  } | null>(null);
  const { data: programs = [] } = usePrograms();

  const onFile = async (file?: File) => {
    if (!file) return;
    setNotice(null);
    setPending(null);
    setFileName(`${file.name}_${formatDate(new Date())}`);
    setStatus('Parsing…');
    try {
      const parsed = await parseUpload(file);
      setRows(parsed);
      setStatus(`${parsed.length} rows parsed.`);
    } catch (e: any) {
      setStatus(null);
      setNotice({
        kind: 'error',
        title: 'Couldn’t read the file',
        text: `${e?.message ?? e}. Check it is a CSV, TSV or Excel file with a header row.`,
        retry: false,
      });
    }
  };

  /** A converted sheet, ready to write — kept so "Save anyway" needn't redo the lookups. */
  type Prepared = {
    id: string;
    pe: string;
    orgUnitName: string;
    existing: CreatedPlan | null;
    imported: ImportResult;
    merged: ReturnType<typeof mergeImportedRows>;
  };
  const [pending, setPending] = useState<Prepared | null>(null);

  const fail = (e: unknown, what: string) => {
    if (e instanceof ImportBlockedError) {
      setNotice({ kind: 'error', title: 'This microplan can’t be changed', text: e.message, retry: false });
      return;
    }
    if (e instanceof PlanConflictError) {
      setNotice({
        kind: 'error',
        title: 'Someone else saved this microplan',
        text: `${e.message} Nothing was written. Save again to apply the sheet on top of their version.`,
        retry: true,
      });
      return;
    }
    const fe = describeError(e, what, 'DHIS2');
    setNotice({
      kind: 'error',
      title: fe.title,
      text: `${fe.detail} Nothing was saved; your file and choices are still here.`,
      retry: fe.retryable,
    });
  };

  /** Step 1: look everything up and build the plan (reads only). */
  const prepare = async (): Promise<Prepared | null> => {
    if (!rows || !user || !orgUnit || !programId) return null;
    const pe = importPeriod(period, new Date());
    const id = createdPlanId(programId, orgUnit.id, pe);
    let existing: CreatedPlan | null;
    try {
      setStatus('Checking for an existing microplan…');
      existing = await retryTransient(() => loadCreatedPlan(engine as any, id));
    } catch (e) {
      fail(e, 'check for an existing microplan');
      return null;
    }
    let imported: ImportResult;
    try {
      setStatus('Matching teams, facilities and settlements…');
      imported = await buildImportedRows(engine as any, teamsFromSheetRows(rows), {
        programId,
        orgUnitId: orgUnit.id,
        source: 'upload',
        fileName,
      });
    } catch (e) {
      fail(e, `look up the facilities and users under ${orgUnit.name}`);
      return null;
    }
    const now = new Date().toISOString();
    const me = { id: user.id, username: user.username, name: user.name };
    try {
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
      return { id, pe, orgUnitName: orgUnit.name, existing, imported, merged };
    } catch (e) {
      fail(e, 'prepare the microplan');
      return null;
    }
  };

  /** Step 2: write it. Not retried automatically — a write is retried by the user. */
  const commit = async (p: Prepared) => {
    try {
      setStatus('Saving to DHIS2 dataStore…');
      await saveCreatedPlan(engine as any, p.merged.plan, { expectedUpdatedAt: p.existing?.updatedAt ?? null });
    } catch (e) {
      fail(e, 'save the microplan');
      return;
    }
    qc.setQueryData(['created-plan', p.id], p.merged.plan);
    qc.invalidateQueries({ queryKey: ['created-plan-index'] });

    const st = p.imported.stats;
    const notes = [
      st.unmatchedUsers.length && `${st.unmatchedUsers.length} team code(s) not found as DHIS2 users (rows left unassigned)`,
      st.unmatchedFacilities.length && `${st.unmatchedFacilities.length} facility name(s) not found under ${p.orgUnitName}`,
      st.unresolvedSettlements && `${st.unresolvedSettlements} settlement name(s) not matched to the register (kept by name)`,
    ].filter(Boolean);
    setNotice({
      kind: notes.length ? 'warning' : 'success',
      title: 'Microplan saved',
      text:
        `Saved to the microplan for ${p.orgUnitName}, ${periodLabel(p.pe)}: ${p.merged.added} row(s) added` +
        (p.merged.replaced ? `, ${p.merged.replaced} replaced` : '') +
        '.' +
        (notes.length ? ` Note: ${notes.join('; ')}.` : ''),
      retry: false,
    });
    setPending(null);
    setRows(null);
    setFileName('');
  };

  const onSave = async (keepNames = false) => {
    setBusy(true);
    setNotice(null);
    try {
      // "Save anyway" reuses what was prepared; anything else starts afresh
      const p = keepNames && pending ? pending : await prepare();
      if (!p) return;
      const st = p.imported.stats;
      if (!keepNames && st.registerFailures > 0) {
        // The settlement service failed for some wards: saving now would turn
        // those settlements into name-only entries. Stop and let the user choose.
        const fe = describeError(st.registerError, 'match the settlement names', 'the settlement service');
        setPending(p);
        setNotice({
          kind: 'warning',
          title: fe.title,
          text:
            `${fe.detail} Settlements in ${st.registerFailures} ward(s) couldn’t be matched to the register. ` +
            'Try again later, or save now and keep those settlements by name (you can pick them from the ' +
            'register on the Create Microplan page afterwards, or upload the sheet again — it replaces the same rows).',
          retry: true,
          keepNames: true,
        });
        return;
      }
      await commit(p);
    } finally {
      setStatus(null);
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
        <button className="btn btn--primary" disabled={!canSave} onClick={() => onSave()}>
          {busy ? 'Saving…' : 'Save microplan'}
        </button>
        {status && <span className="upload__status">{status}</span>}
        {rows && !programId && !status && !notice && (
          <span className="upload__status upload__status--warn">
            Select a program to enable saving.
          </span>
        )}
      </div>

      {notice && (
        <div className="upload__notice" role={notice.kind === 'success' ? 'status' : 'alert'}>
          <NoticeBox
            title={notice.title}
            error={notice.kind === 'error'}
            warning={notice.kind === 'warning'}
            valid={notice.kind === 'success'}
          >
            <p style={{ margin: 0 }}>{notice.text}</p>
            {(notice.retry || notice.keepNames) && !busy && (
              <ButtonStrip className="upload__notice-actions">
                {notice.retry && (
                  <Button small primary onClick={() => onSave()} disabled={!canSave}>
                    Try again
                  </Button>
                )}
                {notice.keepNames && pending && (
                  <Button small onClick={() => onSave(true)}>
                    Save anyway, keeping names
                  </Button>
                )}
              </ButtonStrip>
            )}
          </NoticeBox>
        </div>
      )}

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
