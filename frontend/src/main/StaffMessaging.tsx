import { useState } from 'react';
import { Card } from 'react-bootstrap';

import {
  BreakerAlert,
  MessagingConfirm,
  MessagingCountsTable,
  MessagingHeader,
  MessagingLoading,
  MessagingModes,
  RecentMessages,
  SuppressionsSection,
} from './StaffMessagingParts';
import type { MessagingAsk } from './staffMessagingTypes';
import { useStaffMessaging } from './useStaffMessaging';
import './StaffAdmin.css';

/**
 * "Versand (E-Mail/SMS)" in the staff admin: the safety switches of this
 * server (test mode, SMS dry run), the emergency brake that stops every
 * send once a global limit was hit, recent sends and the addresses that
 * bounced and get no more mail.
 */
const StaffMessaging = () => {
  const { state, loading, busy, fetchState, resetBreaker, deleteSuppression } =
    useStaffMessaging();
  // Asked first: releasing the brake, or a suppression to lift.
  const [ask, setAsk] = useState<MessagingAsk | null>(null);

  if (loading && !state) {
    return <MessagingLoading />;
  }

  if (!state) {
    return null;
  }

  const confirmAsk = () => {
    if (ask?.kind === 'suppression') {
      deleteSuppression(ask.suppression);
    } else if (ask) {
      resetBreaker();
    }
    setAsk(null);
  };

  return (
    <Card className="border-0 shadow-sm my-4 p-3" data-testid="staff-messaging">
      <Card.Body>
        <MessagingHeader onRefresh={fetchState} />
        <MessagingModes state={state} />
        {state.breaker.tripped && (
          <BreakerAlert breaker={state.breaker} busy={busy} onReset={() => setAsk({ kind: 'breaker' })} />
        )}
        <MessagingCountsTable state={state} />
        <RecentMessages messages={state.messages} />
        <SuppressionsSection
          suppressions={state.suppressions}
          busy={busy}
          onDelete={(suppression) => setAsk({ kind: 'suppression', suppression })}
        />
      </Card.Body>

      <MessagingConfirm
        ask={ask}
        breakerReason={state.breaker.reason}
        onConfirm={confirmAsk}
        onCancel={() => setAsk(null)}
      />
    </Card>
  );
};

export default StaffMessaging;
