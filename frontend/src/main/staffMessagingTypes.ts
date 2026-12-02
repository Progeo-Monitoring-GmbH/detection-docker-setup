type MessageStatus =
  | 'sent'
  | 'withheld'
  // Old rows only - the mail test mode is gone.
  | 'redirected'
  | 'dry_run'
  | 'rate_limited'
  | 'suppressed'
  | 'blocked'
  | 'failed'
  | 'bounced';

export type OutboundMessage = {
  id: number;
  channel: 'mail' | 'sms' | 'messenger';
  status: MessageStatus;
  category: string;
  recipient: string;
  actual_recipient: string;
  subject: string;
  created: string | null;
  error: string | null;
  bounce_reason: string | null;
};

export type Suppression = {
  id: number;
  address: string;
  reason: string;
  bounce_count: number;
  last_bounce_at: string | null;
  created: string | null;
};

type MessagingCounts = {
  mail_last_hour: number;
  sms_last_hour: number;
  sms_today: number;
  messenger_last_hour: number;
  messenger_today: number;
};

export type MessagingState = {
  mailing_enabled: boolean;
  sms_dry_run: boolean;
  messenger_dry_run: boolean;
  breaker: {
    tripped: boolean;
    tripped_at: string | null;
    reason: string | null;
  };
  limits: Record<string, number>;
  counts: MessagingCounts;
  messages: OutboundMessage[];
  suppressions: Suppression[];
};

// Asked first: releasing the brake, or a suppression to lift.
export type MessagingAsk =
  | { kind: 'breaker' }
  | { kind: 'suppression'; suppression: Suppression };

export const CHANNEL_BADGES: Record<OutboundMessage['channel'], { bg: string; label: string }> = {
  mail: { bg: 'primary', label: 'Mail' },
  sms: { bg: 'dark', label: 'SMS' },
  messenger: { bg: 'success', label: 'Messenger' },
};

export const STATUS_VARIANT: Record<MessageStatus, string> = {
  sent: 'success',
  withheld: 'secondary',
  redirected: 'info',
  dry_run: 'info',
  rate_limited: 'warning',
  suppressed: 'warning',
  blocked: 'danger',
  failed: 'danger',
  bounced: 'danger',
};

// The send counters in the order the counts table shows them.
export const COUNT_ROWS: { key: keyof MessagingCounts; label: string }[] = [
  { key: 'mail_last_hour', label: 'staff_messaging_count_mail_hour' },
  { key: 'sms_last_hour', label: 'staff_messaging_count_sms_hour' },
  { key: 'sms_today', label: 'staff_messaging_count_sms_today' },
  { key: 'messenger_last_hour', label: 'staff_messaging_count_messenger_hour' },
  { key: 'messenger_today', label: 'staff_messaging_count_messenger_today' },
];
