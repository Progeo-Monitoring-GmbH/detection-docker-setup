/** One SMTP server of GET /v1/interface/smtp/servers/: the main config
 * (key "") or a white-label owner's login (helper/smtp_servers.py). */
export type SmtpServer = {
  key: string;
  label: string;
  main: boolean;
  default: boolean;
  projects: number;
  users: number;
  sender?: string;
  sender_name?: string;
  reply_to?: string;
  bcc?: string;
  server?: string;
  port?: number | string;
  username?: string;
  password?: string;
  domain?: string;
  company?: string;
};

export type PingResult = { ok: boolean; ms: number | null; error: string | null };

/** The snackbar of a failed write: "Request failed: <reason>". */
export const FAILURE = 'Request failed';
