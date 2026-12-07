import type { ReactNode } from 'react';
import { Card } from 'react-bootstrap';
import usePermissions from '../../hooks/usePermissions';
import { testId } from '../testIds';
import InterfaceConfigCard, { type ConfigField, type InterfaceCardSpec } from './InterfaceConfigCard';
import { SignalLinkPanel, WhatsAppWebhookPanel } from './interfaceMessengerPanels';
import { PASSWORD_MASK } from './interfaceParts';
import NodeLinkPanel from './NodeLinkPanel';
import SmtpServersPanel from './SmtpServersPanel';

const SMTP_CARD: InterfaceCardSpec = {
  kind: 'smtp',
  label: 'SMTP',
  title: 'SMTP Server',
  testId: 'interface-smtp',
  editPermission: 'module_interface_smtp_edit',
  description: (
    <>
      Used for alarm / report mails. Leave the password empty or unchanged ({PASSWORD_MASK}) to keep the
      stored one.
    </>
  ),
  fields: [
    { key: 'sender', label: 'Sender', placeholder: 'Mess-Server <kontakt@progeo.com>', md: 6 },
    { key: 'reply_to', label: 'Reply-To', md: 6 },
    { key: 'server', label: 'Server', placeholder: 'smtp.progeo.com', md: 5 },
    { key: 'port', label: 'Port', number: { fallback: 587 }, md: 2 },
    { key: 'username', label: 'Username', md: 3 },
    { key: 'password', label: 'Password', secret: true, md: 2 },
  ],
  test: { mode: 'connection', hint: 'Connects to the server, checks TLS and login. No mail is sent.' },
};

const MODBUS_CARD: InterfaceCardSpec = {
  kind: 'modbus',
  label: 'Modbus',
  title: 'Modbus TCP',
  testId: 'interface-modbus',
  editPermission: 'module_interface_modbus_edit',
  description: 'Connection used for device communication via Modbus TCP.',
  fields: [
    { key: 'host', label: 'Host', placeholder: '127.0.0.1', md: 4 },
    { key: 'port', label: 'Port', number: { fallback: 502, asNumber: true }, md: 2 },
    { key: 'unit_id', label: 'Unit ID', number: { fallback: 1, asNumber: true }, md: 2 },
    { key: 'timeout', label: 'Timeout (s)', number: { fallback: 3, asNumber: true }, md: 2 },
    { key: 'start_address', label: 'Start address', number: { fallback: 0, asNumber: true }, md: 2 },
  ],
  test: {
    mode: 'connection',
    hint: 'Connects to the server and reads the register at the start address. Nothing is written.',
  },
};

/** Esendex SMS gateway: the account and a real "send test SMS". */
const SMS_CARD: InterfaceCardSpec = {
  kind: 'sms',
  label: 'SMS',
  title: 'SMS (Esendex)',
  testId: 'interface-sms',
  editPermission: 'module_interface_sms_edit',
  description: (
    <>
      Esendex gateway used to send SMS notifications. Credentials can also be set via <code>ESENDEX_*</code>{' '}
      env vars until saved here.
    </>
  ),
  fields: [
    { key: 'account_reference', label: 'Account reference', placeholder: 'EX0000000', md: 6 },
    { key: 'username', label: 'Username', md: 3 },
    { key: 'password', label: 'Password', secret: true, md: 3 },
    { key: 'from', label: 'From (sender id)', placeholder: 'Progeo', md: 6 },
  ],
  test: {
    mode: 'send',
    heading: 'Send a test SMS',
    button: 'Send test SMS',
    hint: 'Sends one real SMS via Esendex (costs one SMS).',
    note: 'Sends a real SMS to the given number using the config above – even if it is not saved yet.',
    placeholder: '+49 151 2345678',
    missing: 'Enter a recipient phone number first.',
    inputType: 'tel',
  },
};

type MessengerService = 'signal' | 'whatsapp' | 'matrix';

/** A messenger gateway's card: its config and a real "send test message" - the SMS permissions. */
const messengerCard = (
  service: MessengerService,
  title: string,
  toPlaceholder: string,
  description: ReactNode,
  fields: ConfigField[],
  extra?: InterfaceCardSpec['extra'],
): InterfaceCardSpec => ({
  kind: `messenger/${service}`,
  label: title,
  title: `Messenger: ${title}`,
  testId: testId('interface-messenger', service),
  editPermission: 'module_interface_sms_edit',
  description,
  fields,
  test: {
    mode: 'send',
    heading: 'Send a test message',
    button: 'Send test message',
    hint: `Sends one real ${title} message.`,
    note: 'Uses the config above – even if it is not saved yet.',
    placeholder: toPlaceholder,
    missing: 'Enter a recipient first.',
    languages: service === 'whatsapp',
  },
  extra,
});

/** The three messenger gateways (helper/messenger.py) - one card each. */
const MESSENGER_CARDS: InterfaceCardSpec[] = [
  messengerCard(
    'signal',
    'Signal',
    '+49 151 2345678',
    <>
      Sent through Matrix: the Signal bridge (<code>progeo-signal-bridge</code>,
      compose profile <code>messenger</code>) is linked to ProGeo&apos;s Signal
      number, and the Matrix bot writes into the bridged chats – so the Matrix
      card below must be set up too. The provisioning secret is{' '}
      <code>MATRIX_SIGNAL_PROVISIONING_SECRET</code> of <code>.env</code>.
    </>,
    [
      { key: 'bridge_url', label: 'Bridge URL', placeholder: 'http://progeo-signal-bridge:29328', md: 6 },
      { key: 'provisioning_secret', label: 'Provisioning secret', secret: true, md: 6 },
    ],
    (canEdit) => <SignalLinkPanel canEdit={canEdit} />,
  ),
  messengerCard(
    'whatsapp',
    'WhatsApp',
    '+49 151 2345678',
    <>
      WhatsApp Business Cloud API (Meta). Messages the business starts are
      only delivered as approved templates (category Utility) with two body
      parameters: <code>{'{{1}}'}</code> the headline, <code>{'{{2}}'}</code> the
      details. Each recipient gets the template in their language if it is
      listed under <strong>approved languages</strong>, otherwise in the
      fallback language. Without a template, messages only arrive within 24h
      after the user last wrote to the business number. Env fallback:{' '}
      <code>WHATSAPP_*</code>.
    </>,
    [
      { key: 'phone_number_id', label: 'Phone number ID', md: 6 },
      { key: 'access_token', label: 'Access token', secret: true, md: 6 },
      { key: 'template', label: 'Template name', placeholder: 'progeo_alarm', md: 3 },
      { key: 'template_languages', label: 'Approved languages', placeholder: 'de,en,nl', md: 3 },
      { key: 'template_language', label: 'Fallback language', placeholder: 'de', md: 3 },
      { key: 'api_version', label: 'Graph API version', placeholder: 'v21.0', md: 3 },
    ],
    () => <WhatsAppWebhookPanel />,
  ),
  messengerCard(
    'matrix',
    'Matrix',
    '@name:matrix.progeo.com',
    <>
      A bot account on a Matrix homeserver – our own runs in the compose
      profile <code>messenger</code> (<code>http://progeo-matrix:8008</code>).
      The bot&apos;s token: <code>mas-cli manage issue-compatibility-token
      progeo-bot</code> (docker/matrix/README.md). Each user gets a direct room on
      the first message and has to accept the invite. Messages are not
      end-to-end encrypted. Env fallback: <code>MATRIX_*</code>.
    </>,
    [
      { key: 'homeserver', label: 'Homeserver', placeholder: 'http://progeo-matrix:8008', md: 6 },
      { key: 'access_token', label: 'Bot access token', secret: true, md: 6 },
    ],
  ),
];

/**
 * Schnittstelle page (/interface/, system-wide - not tied to a
 * location): runtime configuration of the SMTP server, the Modbus
 * connection, the Esendex SMS gateway and the messenger gateways (stored in
 * SystemConfig, falls back to django.env until saved). The messenger cards
 * share the SMS permissions - both are text message gateways. Cards are shown according to the granular
 * module_interface_* permissions; the page itself needs
 * module_interface_enabled (access.ts). Every card is a FoldPanel, folded
 * by default - an InterfaceConfigCard loads its config when it is unfolded.
 * On a node server staff also get the link to its root server (NodeLinkPanel).
 */
const LocationInterfaceTab = () => {
  const { hasPermission } = usePermissions();
  const smtp = hasPermission('module_interface_smtp_enabled');
  const cards = [
    smtp ? <InterfaceConfigCard key="smtp" spec={SMTP_CARD} /> : null,
    smtp ? <SmtpServersPanel key="smtp-servers" /> : null,
    hasPermission('module_interface_modbus_enabled') ? <InterfaceConfigCard key="modbus" spec={MODBUS_CARD} /> : null,
    ...(hasPermission('module_interface_sms_enabled')
      ? [SMS_CARD, ...MESSENGER_CARDS].map((spec) => <InterfaceConfigCard key={spec.kind} spec={spec} />)
      : []),
  ].filter(Boolean);

  if (cards.length === 0) {
    return (
      <div className="d-flex flex-column gap-4" data-testid="page-location-schnittstelle">
        <NodeLinkPanel />
        <Card className="border-0 shadow-sm p-2">
          <Card.Body className="text-muted small" data-testid="interface-no-access">
            Für keine Schnittstelle ist der Zugriff freigeschaltet
            (<code>module_interface_smtp_enabled</code> /{' '}
            <code>module_interface_modbus_enabled</code> /{' '}
            <code>module_interface_sms_enabled</code>).
          </Card.Body>
        </Card>
      </div>
    );
  }

  return (
    <div className="d-flex flex-column gap-4" data-testid="page-location-schnittstelle">
      <NodeLinkPanel />
      {cards}
    </div>
  );
};

export default LocationInterfaceTab;
