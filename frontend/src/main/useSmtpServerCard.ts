import { useState } from 'react';
import { useMutation } from '../hooks/useMutation';
import type { TestResult } from './interfaceParts';
import { FAILURE, type SmtpServer } from './smtpServers';

/** One server card's state: the owner's form, and testing, saving or deleting the server. */
export const useSmtpServerCard = (server: SmtpServer, onChanged: () => void) => {
  const { run } = useMutation();
  const [form, setForm] = useState<SmtpServer>({ ...server, password: '' });
  const [busy, setBusy] = useState<'save' | 'test' | 'delete' | null>(null);
  const [result, setResult] = useState<TestResult | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const base = `/v1/interface/smtp/servers/${server.key}/`;

  const test = () => {
    setBusy('test');
    setResult(null);
    const url = server.main ? '/v1/interface/smtp/test/' : `${base}test/`;
    void run(url, server.main ? {} : { ...form }, {
      failure: FAILURE,
      onSuccess: (response) => {
        setResult((response?.data?.test || {}) as TestResult);
        setBusy(null);
      },
      onError: () => setBusy(null),
    });
  };
  const save = () => {
    setBusy('save');
    void run(base, { ...server, ...form }, {
      success: `SMTP server ${server.label} saved.`,
      failure: FAILURE,
      onSuccess: () => {
        setBusy(null);
        onChanged();
      },
      onError: () => setBusy(null),
    });
  };
  const remove = () => {
    setBusy('delete');
    void run(`${base}delete/`, {}, {
      success: `SMTP server ${server.label} deleted.`,
      failure: FAILURE,
      onSuccess: () => {
        setBusy(null);
        setConfirmDelete(false);
        onChanged();
      },
      onError: () => setBusy(null),
    });
  };

  return { form, setForm, busy, result, confirmDelete, setConfirmDelete, test, save, remove };
};

export type SmtpServerCardState = ReturnType<typeof useSmtpServerCard>;
