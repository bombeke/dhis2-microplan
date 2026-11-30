import React, { useState } from 'react';
import {
  Button,
  ButtonStrip,
  LinearLoader,
  Modal,
  ModalActions,
  ModalContent,
  ModalTitle,
  NoticeBox,
} from '@dhis2/ui';
import { useLegacyUpgrade } from '../hooks/useLegacyUpgrade';
import type { UserRef } from '../lib/createdPlanStore';

/**
 * The one-time upgrade of legacy uploaded microplans (see legacyMigration.ts),
 * offered to administrators only while it is needed: a notice above the page
 * and, from it, a dialog that runs it and reports the outcome. Once every
 * legacy upload has been converted the marker is set and none of this renders
 * again.
 */
export const LegacyUpgrade: React.FC<{ me: UserRef | null; isAdmin: boolean }> = ({ me, isAdmin }) => {
  const { check, run, progress } = useLegacyUpgrade(me, isAdmin);
  const [open, setOpen] = useState(false);

  const pending = check.data?.pending ?? [];
  const outcome = run.data;
  const finished = outcome?.state.status === 'DONE';
  // keep the dialog (with its report) after the run, even once the check says "not needed"
  if (!open && !check.data?.needed) return null;

  return (
    <>
      {check.data?.needed && (
        <div className="px-3 pt-3 sm:px-6">
          <NoticeBox warning title="Microplan data upgrade needed">
            <div className="flex flex-col gap-2">
              <span>
                {pending.length} microplan upload{pending.length === 1 ? '' : 's'} from the previous version of
                this app {pending.length === 1 ? 'is' : 'are'} stored in the old format, which the map and the
                Microplans list no longer read. Run the one-time upgrade to convert them into Create Microplan
                plans.
              </span>
              <div>
                <Button small primary onClick={() => setOpen(true)}>
                  Review and upgrade…
                </Button>
              </div>
            </div>
          </NoticeBox>
        </div>
      )}

      {open && (
        <Modal large onClose={run.isPending ? undefined : () => setOpen(false)} position="middle">
          <ModalTitle>Upgrade uploaded microplans</ModalTitle>
          <ModalContent>
            <div className="flex flex-col gap-3 text-[13.5px]">
              {!outcome && (
                <>
                  <p className="m-0">
                    Each upload becomes rows of the Create Microplan plan for its programme, org unit and month:
                    team codes are matched to DHIS2 users, facility names to the programme’s org units, and
                    settlement names to the settlement register. Anything that can’t be matched is kept by name.
                    Several uploads for the same plan are combined, later uploads winning. A plan already built
                    on the Create Microplan page only receives rows it doesn’t have; one that is awaiting review
                    or approved is left unchanged. Converted plans start as drafts.
                  </p>
                  <p className="m-0 text-muted">
                    The old data is not deleted. If the run is interrupted, running it again continues where
                    it stopped.
                  </p>
                  <ul className="m-0 max-h-48 overflow-auto ps-5 text-[12.5px]">
                    {pending.map((e) => (
                      <li key={e.id}>
                        <strong>{e.fileName}</strong> — {e.programName || e.programId} · {e.orgUnitName} ·{' '}
                        {e.period || 'no period'} · uploaded by {e.uploadedBy}
                      </li>
                    ))}
                  </ul>
                </>
              )}

              {run.isPending && (
                <div className="flex flex-col gap-1">
                  <LinearLoader
                    amount={progress && progress.total ? Math.round((progress.done / progress.total) * 100) : 0}
                  />
                  <span className="text-muted">
                    {progress ? `${progress.done} of ${progress.total}` : 'Starting…'}
                    {progress?.current ? ` — ${progress.current}` : ''}
                  </span>
                </div>
              )}

              {run.error && (
                <NoticeBox error title="The upgrade stopped">
                  {(run.error as Error).message}. Nothing converted so far is lost; run it again to continue.
                </NoticeBox>
              )}

              {outcome && (
                <NoticeBox
                  {...(finished ? { valid: true } : { warning: true })}
                  title={finished ? 'Upgrade complete' : 'Upgrade partly complete'}
                >
                  <ul className="m-0 ps-5">
                    <li>
                      {Object.keys(outcome.state.migrated).length} upload(s) converted into {outcome.plansWritten}{' '}
                      plan(s) this run, {outcome.rowsAdded} row(s) written.
                    </li>
                    {Object.keys(outcome.state.skipped).length > 0 && (
                      <li>
                        {Object.keys(outcome.state.skipped).length} skipped:{' '}
                        {Object.values(outcome.state.skipped).slice(0, 3).join(' ')}
                      </li>
                    )}
                    {Object.keys(outcome.state.failed).length > 0 && (
                      <li>
                        {Object.keys(outcome.state.failed).length} failed:{' '}
                        {Object.values(outcome.state.failed).slice(0, 3).join(' ')} — run the upgrade again to
                        retry them.
                      </li>
                    )}
                    {outcome.unmatchedUsers.length > 0 && (
                      <li>
                        Team codes not found as users (rows left unassigned):{' '}
                        {outcome.unmatchedUsers.slice(0, 10).join(', ')}
                        {outcome.unmatchedUsers.length > 10 && '…'}
                      </li>
                    )}
                    {outcome.unmatchedFacilities.length > 0 && (
                      <li>
                        Facility names not found: {outcome.unmatchedFacilities.slice(0, 10).join(', ')}
                        {outcome.unmatchedFacilities.length > 10 && '…'}
                      </li>
                    )}
                    {outcome.unresolvedSettlements > 0 && (
                      <li>{outcome.unresolvedSettlements} settlement name(s) not in the register, kept by name.</li>
                    )}
                    {finished && <li>The upgrade is now switched off.</li>}
                  </ul>
                </NoticeBox>
              )}
            </div>
          </ModalContent>
          <ModalActions>
            <ButtonStrip end>
              <Button secondary disabled={run.isPending} onClick={() => setOpen(false)}>
                {outcome ? 'Close' : 'Not now'}
              </Button>
              {!finished && (
                <Button primary loading={run.isPending} disabled={!me} onClick={() => run.mutate()}>
                  {outcome || run.error ? 'Run again' : 'Run upgrade'}
                </Button>
              )}
            </ButtonStrip>
          </ModalActions>
        </Modal>
      )}
    </>
  );
};
