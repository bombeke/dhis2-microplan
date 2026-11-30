import React, { useEffect, useMemo, useState } from 'react';
import {
  Button,
  ButtonStrip,
  Table,
  TableHead,
  TableRowHead,
  TableCellHead,
  TableBody,
  TableRow,
  TableCell,
  Pagination,
  Tag,
} from '@dhis2/ui';
import { useCreatedPlanIndex, useDeleteCreatedPlan } from '../hooks/useCreatePlan';
import { useStore } from '../store/useStore';
import { useCreatePlanStore } from '../store/useCreatePlanStore';
import { periodLabel, scheduleOf } from '../lib/planSchedule';
import { isEditableStatus, STATUS_LABEL, type CreatedPlanIndexEntry } from '../lib/createdPlanStore';
import { useRoute } from '../hooks/useRoute';
import { useUserPermissions } from '@/hooks/useUserPermissions';

const PAGE_SIZES = ['10', '25', '50', '100'];
const DEFAULT_PAGE_SIZE = 10;

const STATUS_TAG: Record<string, { positive?: boolean; neutral?: boolean; negative?: boolean }> = {
  DRAFT: { neutral: true },
  SUBMITTED: {},
  APPROVED: { positive: true },
  SENT_BACK: { negative: true },
};

/**
 * Catalogue of microplans — the Create Microplan catalogue
 * (dataStore/microplan/created-index). It lists plans built on the Create
 * Microplan page, spreadsheets imported on the Upload page, and legacy uploads
 * converted by the one-time upgrade; the "Source" column names the file(s) a
 * plan was imported from.
 *
 * Each row can be opened on the Create Microplan page, shown on the map (which
 * sets the map's programme and org-unit filters), or — while it is still a
 * draft or sent back — deleted by a holder of F_DELETE_MICROPLAN.
 *
 * Paged with @dhis2/ui's Pagination — the control only shows once there are
 * more plans than fit on one page.
 */
export const FilesPage: React.FC = () => {
  const { data: plans, isLoading, error } = useCreatedPlanIndex();
  const { permissions } = useUserPermissions();
  const canDeletePlan = permissions?.canAny(['F_DELETE_MICROPLAN', 'ALL']) ?? false;
  const canOpenPlan = permissions?.canAny(['F_CREATE_MICROPLAN', 'F_APPROVE_MICROPLAN']) ?? false;
  const canUpload = permissions?.can('F_ADD_MICROPLAN') ?? false;

  const del = useDeleteCreatedPlan();
  const { setMapFilter } = useStore();
  const { patchFilters } = useCreatePlanStore();
  const [, navigate] = useRoute();

  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);

  const sorted = useMemo(
    () => [...(plans ?? [])].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    [plans]
  );
  const total = sorted.length;
  const pageCount = Math.max(1, Math.ceil(total / pageSize));

  useEffect(() => {
    if (page > pageCount) setPage(pageCount);
  }, [page, pageCount]);

  const pageRows = useMemo(() => {
    const start = (page - 1) * pageSize;
    return sorted.slice(start, start + pageSize);
  }, [sorted, page, pageSize]);

  const showOnMap = (p: CreatedPlanIndexEntry) => {
    setMapFilter('programId', p.programId);
    setMapFilter('orgUnitId', p.orgUnitId);
    navigate('map');
  };

  const open = (p: CreatedPlanIndexEntry) => {
    patchFilters({
      programId: p.programId,
      orgUnitId: p.orgUnitId,
      schedule: p.schedule ?? scheduleOf(p.period) ?? 'MONTHLY',
      period: p.period,
    });
    navigate('create');
  };

  return (
    <div className="page page--files">
      <div className="page__bar">
        <h2>Microplans</h2>
        {canUpload && (
          <Button small onClick={() => navigate('upload')}>
            + Upload new
          </Button>
        )}
      </div>

      {isLoading && <p className="muted">Loading from dataStore…</p>}
      {error && <p className="error">Failed to load: {(error as Error).message}</p>}
      {plans && plans.length === 0 && (
        <p className="muted">
          No microplans yet. Create one on the Create Microplan page, or upload a spreadsheet.
        </p>
      )}

      {total > 0 && (
        <>
          <Table className="filetable">
            <TableHead>
              <TableRowHead>
                <TableCellHead>Program</TableCellHead>
                <TableCellHead>Period</TableCellHead>
                <TableCellHead>Org unit</TableCellHead>
                <TableCellHead>Status</TableCellHead>
                <TableCellHead>Rows</TableCellHead>
                <TableCellHead>Source</TableCellHead>
                <TableCellHead>Created by</TableCellHead>
                <TableCellHead>Updated</TableCellHead>
                <TableCellHead></TableCellHead>
              </TableRowHead>
            </TableHead>
            <TableBody>
              {pageRows.map((p) => (
                <TableRow key={p.id}>
                  <TableCell>{p.programName || <span className="muted">—</span>}</TableCell>
                  <TableCell>{periodLabel(p.period)}</TableCell>
                  <TableCell>{p.orgUnitName}</TableCell>
                  <TableCell>
                    <Tag {...(STATUS_TAG[p.status] ?? {})}>{STATUS_LABEL[p.status] ?? p.status}</Tag>
                  </TableCell>
                  <TableCell>{p.rowCount}</TableCell>
                  <TableCell>
                    {p.sourceFiles?.length ? (
                      <span title={p.sourceFiles.join('\n')}>
                        {p.sourceFiles[p.sourceFiles.length - 1]}
                        {p.sourceFiles.length > 1 && ` +${p.sourceFiles.length - 1}`}
                      </span>
                    ) : (
                      <span className="muted">Created in app</span>
                    )}
                  </TableCell>
                  <TableCell>{p.createdBy?.name || p.createdBy?.username}</TableCell>
                  <TableCell>{new Date(p.updatedAt).toLocaleDateString()}</TableCell>
                  <TableCell>
                    <ButtonStrip>
                      {canOpenPlan && (
                        <Button small onClick={() => open(p)}>
                          Open
                        </Button>
                      )}
                      <Button small onClick={() => showOnMap(p)}>
                        Show on map
                      </Button>
                      {canDeletePlan && isEditableStatus(p.status) && (
                        <Button
                          small
                          destructive
                          loading={del.isPending && del.variables === p.id}
                          onClick={() => {
                            if (confirm(`Delete the microplan for ${p.orgUnitName}, ${periodLabel(p.period)}?`)) {
                              del.mutate(p.id);
                            }
                          }}
                        >
                          Delete
                        </Button>
                      )}
                    </ButtonStrip>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>

          {total > pageSize && (
            <Pagination
              page={page}
              pageCount={pageCount}
              pageSize={pageSize}
              pageSizes={PAGE_SIZES}
              total={total}
              onPageChange={setPage}
              onPageSizeChange={(size) => {
                setPageSize(size);
                setPage(1);
              }}
            />
          )}
        </>
      )}
    </div>
  );
};
