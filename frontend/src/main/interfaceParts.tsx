import { Alert, Spinner } from 'react-bootstrap';
import { childTestId } from '../testIds';

/** What the backend answers instead of a stored secret - empty or unchanged keeps the stored one. */
export const PASSWORD_MASK = '********';

/** The answer of a "test connection" / "send test message" run. */
export type TestResult = {
  ok?: boolean;
  steps?: string[];
  error?: string;
};

/**
 * The result of a test run: green when ok, red with the error and the steps
 * reached so far when it failed. `compact`: a few small lines instead of the
 * alert box - for a card in a list (the SMTP servers).
 */
export const TestFeedback = ({
  result,
  testId,
  compact = false,
}: {
  result: TestResult | null;
  testId?: string;
  compact?: boolean;
}) => {
  if (!result) {
    return null;
  }
  const ok = Boolean(result.ok);
  const state = ok ? 'Test successful' : 'Test failed';
  const steps = Array.isArray(result.steps) && result.steps.length > 0 && (
    <ul className={compact ? 'mb-0 mt-1 ps-3 text-muted' : 'mb-0 mt-1 ps-3'} data-testid={childTestId(testId, 'steps')}>
      {result.steps.map((step, index) => (
        <li key={index}>{step}</li>
      ))}
    </ul>
  );
  if (compact) {
    return (
      <div className={`small mt-2 ${ok ? 'text-success' : 'text-danger'}`} data-testid={testId}>
        <span className="fw-semibold" data-testid={childTestId(testId, 'state')}>
          {state}
        </span>
        {result.error && (
          <span className="text-break" data-testid={childTestId(testId, 'error')}>
            {' '}
            – {result.error}
          </span>
        )}
        {steps}
      </div>
    );
  }
  return (
    <Alert variant={ok ? 'success' : 'danger'} className="mt-3 mb-0 py-2 small" data-testid={testId}>
      <div className="fw-semibold" data-testid={childTestId(testId, 'state')}>
        {state}
      </div>
      {result.error && (
        <div className="text-break" data-testid={childTestId(testId, 'error')}>
          {result.error}
        </div>
      )}
      {steps}
    </Alert>
  );
};

/** A button's label - a spinner and `busyText` while its request runs. */
export const BusyLabel = ({ busy, busyText, children }: { busy: boolean; busyText: string; children: string }) =>
  busy ? (
    <>
      <Spinner size="sm" animation="border" className="me-1" />
      {busyText}
    </>
  ) : (
    <>{children}</>
  );
