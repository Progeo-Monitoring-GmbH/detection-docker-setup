import type { ReactNode } from 'react';
import { Badge, Form, Spinner } from 'react-bootstrap';
import { ArrowRepeat, BoxArrowUpRight, Download, ListCheck } from 'react-bootstrap-icons';
import PillButton from '../components/ui/kit/PillButton';
import { repeatedTestId } from '../testIds';
import { formatDate } from './dateFormat';
import { formatSize, groupOf, GROUPS, KIND_LABEL, type MeaDocument, readable } from './klemmlisteModel';
import type { MeaDocumentsState } from './useMeaDocuments';

/** A busy button's spinner, else its icon. */
const busyIcon = (busy: boolean, icon: ReactNode) =>
  busy ? <Spinner animation="border" size="sm" /> : icon;

/** Another Airtable project number to read the documents of - or the location's own again. */
const ProjectForm = ({ state, locationId }: { state: MeaDocumentsState; locationId: number }) => (
  <Form
    className="lageplan-klemmliste-project"
    onSubmit={(event) => {
      event.preventDefault();
      state.switchProject(state.projectInput);
    }}
    data-testid="lageplan-wizard-mea-project"
  >
    <Form.Label htmlFor="lageplan-wizard-mea-project-number" className="lageplan-klemmliste-muted mb-0">
      Project number
    </Form.Label>
    <Form.Control
      id="lageplan-wizard-mea-project-number"
      size="sm"
      inputMode="numeric"
      value={state.projectInput}
      placeholder={String(locationId)}
      onChange={(event) => state.setProjectInput(event.target.value.replace(/\D/g, ''))}
      data-testid="lageplan-wizard-mea-project-number"
    />
    <PillButton
      variant="ghost"
      label="Load"
      onClick={() => state.switchProject(state.projectInput)}
      disabled={state.loadingDocuments || state.projectInput.trim() === state.projectNumber}
      testId="lageplan-wizard-mea-project-load"
    />
    {state.projectNumber && (
      <PillButton
        variant="ghost"
        label={`Own project (${locationId})`}
        onClick={() => state.switchProject('')}
        disabled={state.loadingDocuments}
        testId="lageplan-wizard-mea-project-own"
      />
    )}
  </Form>
);

/** When the record last changed in Airtable ("Name/Typ geändert"), else when it was added. */
const DocumentDate = ({ document }: { document: MeaDocument }) => {
  if (!document.modified && !document.created) {
    return null;
  }
  return (
    <span className="lageplan-klemmliste-muted" {...repeatedTestId('lageplan-wizard-mea-changed', document.id)}>
      {document.modified
        ? `changed ${formatDate(document.modified, 'date')}`
        : `added ${formatDate(document.created, 'date')}`}
    </span>
  );
};

/** One document: ticked to be read with others, read, downloaded. */
const DocumentItem = ({ document, state }: { document: MeaDocument; state: MeaDocumentsState }) => {
  const canRead = readable(document);
  return (
    <li {...repeatedTestId('lageplan-wizard-mea-document', document.id)}>
      {canRead ? (
        <Form.Check
          type="checkbox"
          id={`lageplan-wizard-mea-select-${document.id}`}
          className="lageplan-klemmliste-select"
          checked={state.selected.includes(document.id)}
          disabled={state.starting !== null}
          onChange={() => state.toggleSelected(document.id)}
          aria-label={`Select ${document.name} to read with others`}
          {...repeatedTestId('lageplan-wizard-mea-select', document.id)}
        />
      ) : (
        <span className="lageplan-klemmliste-select" />
      )}
      <Badge bg="light" text="dark" className="lageplan-klemmliste-kind">
        {KIND_LABEL[document.kind]}
      </Badge>
      <span className="lageplan-klemmliste-name" title={document.name}>
        {document.name}
      </span>
      <span className="lageplan-klemmliste-muted">{formatSize(document.size)}</span>
      <DocumentDate document={document} />
      <span className="lageplan-klemmliste-actions">
        {canRead && (
          <PillButton
            icon={busyIcon(state.starting === document.id, <ListCheck size={13} />)}
            label="Read names"
            onClick={() => state.readFromAirtable([document], document.id)}
            disabled={state.starting !== null}
            testId="lageplan-wizard-mea-read"
            testKey={document.id}
          />
        )}
        <PillButton
          variant="ghost"
          icon={busyIcon(state.downloading === document.id, <Download size={13} />)}
          label="Download"
          onClick={() => void state.download(document)}
          disabled={state.downloading !== null}
          testId="lageplan-wizard-mea-download"
          testKey={document.id}
        />
      </span>
    </li>
  );
};

/** The documents by group (MEA-Dokumente, Zeichnungen). */
const DocumentGroups = ({ documents, state }: { documents: MeaDocument[]; state: MeaDocumentsState }) =>
  GROUPS.map(({ group, label }) => {
    const inGroup = documents.filter((document) => groupOf(document) === group);
    return (
      <div key={group} className="lageplan-klemmliste-group" {...repeatedTestId('lageplan-wizard-mea-group', group)}>
        <div className="lageplan-klemmliste-group-title">{label}</div>
        {inGroup.length === 0 ? (
          <div className="lageplan-klemmliste-note">No CAD plan or PDF in {label}.</div>
        ) : (
          <ul className="lageplan-klemmliste-documents">
            {inGroup.map((document) => (
              <DocumentItem key={document.id} document={document} state={state} />
            ))}
          </ul>
        )}
      </div>
    );
  });

/** The documents - or why there are none (yet). */
const DocumentList = ({ state }: { state: MeaDocumentsState }) => {
  const { documents } = state;
  if (state.documentsError) {
    return (
      <div className="lageplan-klemmliste-note lageplan-klemmliste-note--danger" data-testid="lageplan-wizard-mea-error">
        {state.documentsError}
      </div>
    );
  }
  if (documents === null || (state.loadingDocuments && !documents.length)) {
    return (
      <div className="lageplan-klemmliste-note">
        <Spinner animation="border" size="sm" className="me-2" />
        Loading the documents…
      </div>
    );
  }
  if (!state.projectFound) {
    return (
      <div className="lageplan-klemmliste-note" data-testid="lageplan-wizard-mea-no-project">
        {state.projectNumber
          ? `No Airtable project with the number ${state.projectNumber}.`
          : 'No Airtable project for this location (project number or Airtable link).'}
      </div>
    );
  }
  if (documents.length === 0) {
    return (
      <div className="lageplan-klemmliste-note" data-testid="lageplan-wizard-mea-empty">
        No CAD plan, Router_Daten.txt or PDF among the project&apos;s MEA documents and drawings.
      </div>
    );
  }
  return <DocumentGroups documents={documents} state={state} />;
};

/**
 * Staff: the location's MEA documents and drawings (Zeichnungen (Verlegplan))
 * from Airtable - each downloadable, any MEA PDF readable as Klemmliste (one or
 * several ticked together); a link opens the project in Airtable.
 */
const KlemmlisteDocuments = ({ state, locationId }: { state: MeaDocumentsState; locationId: number }) => {
  const { chosenDocuments } = state;
  return (
    <div className="lageplan-klemmliste-section" data-testid="lageplan-wizard-mea-documents">
      <div className="lageplan-klemmliste-section-head">
        <span className="lageplan-klemmliste-section-title">MEA documents and drawings (Airtable)</span>
        <span className="lageplan-klemmliste-actions">
          <ProjectForm state={state} locationId={locationId} />
          {state.projectUrl && (
            <a
              className="progeo-pill progeo-pill--ghost lageplan-klemmliste-link"
              href={state.projectUrl}
              target="_blank"
              rel="noopener noreferrer"
              title="Open the project in Airtable"
              data-testid="lageplan-wizard-mea-airtable-link"
            >
              <BoxArrowUpRight size={13} />
              Open in Airtable
            </a>
          )}
          {chosenDocuments.length > 0 && (
            // One list per measuring unit (MEA 1 ... MEA 6), ticked by hand: read together, applied together.
            <PillButton
              icon={busyIcon(state.starting === 'selected', <ListCheck size={13} />)}
              label={`Read ${chosenDocuments.length} selected`}
              onClick={() => state.readFromAirtable(chosenDocuments, 'selected')}
              disabled={state.starting !== null}
              testId="lageplan-wizard-mea-read-selected"
            />
          )}
          <PillButton
            variant="ghost"
            icon={busyIcon(state.loadingDocuments, <ArrowRepeat size={13} />)}
            label="Refresh"
            onClick={state.refreshDocuments}
            disabled={state.loadingDocuments}
            testId="lageplan-wizard-mea-refresh"
          />
        </span>
      </div>
      <DocumentList state={state} />
    </div>
  );
};

export default KlemmlisteDocuments;
