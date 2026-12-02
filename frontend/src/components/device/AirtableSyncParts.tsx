import { Alert, Button, Col, Form, Row, Spinner } from 'react-bootstrap';
import { PlusCircle } from 'react-bootstrap-icons';
import type { AirtableSync } from './AirtableSyncPanel';

/** How many locations the sync updated, and which fields. */
export const AirtableSyncSummary = ({ airtable }: { airtable: AirtableSync }) => (
  <>
    <small className="text-muted d-block mb-3" data-testid="airtable-sync-summary">
      {airtable.updated.length} existing location(s) updated, {airtable.unchanged} already up to date.{' '}
      {airtable.available.length} project(s) without a location.
    </small>

    {airtable.updated.length > 0 && (
      <Alert variant="info" className="small" data-testid="airtable-sync-updated">
        Updated:{' '}
        {airtable.updated.map((location) => `${location.project_id} (${location.fields.join(', ')})`).join('; ')}
      </Alert>
    )}
  </>
);

type ImportControlsProps = {
  accounts: AirtableSync['accounts'];
  importAccount: string;
  onAccount: (account: string) => void;
  selectedCount: number;
  importing: boolean;
  onImport: () => void;
};

/** The account of the new locations and the button that creates them. */
export const AirtableImportControls = ({
  accounts,
  importAccount,
  onAccount,
  selectedCount,
  importing,
  onImport,
}: ImportControlsProps) => (
  <Row className="g-2 align-items-end mt-2">
    <Col md={4}>
      <Form.Label className="text-muted small mb-1">Account of the new locations</Form.Label>
      <Form.Select
        value={importAccount}
        onChange={(event) => onAccount(event.target.value)}
        data-testid="airtable-sync-account"
      >
        <option value="">Select account…</option>
        {accounts.map((account) => (
          <option key={account.id} value={account.id}>
            {account.name}
          </option>
        ))}
      </Form.Select>
    </Col>
    <Col md="auto">
      <Button
        variant="primary"
        onClick={onImport}
        disabled={importing || !selectedCount || !importAccount}
        data-testid="airtable-sync-import"
      >
        {importing ? (
          <Spinner size="sm" animation="border" className="me-2" />
        ) : (
          <PlusCircle className="me-2" />
        )}
        Create {selectedCount || ''} location(s)
      </Button>
    </Col>
  </Row>
);
