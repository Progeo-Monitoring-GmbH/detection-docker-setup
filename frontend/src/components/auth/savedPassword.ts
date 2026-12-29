type PasswordCredentialConstructor = new (data: { id: string; name?: string; password: string }) => Credential;

/**
 * Offers the browser's password manager to save or update the password of
 * `loginName` (what the login form takes: the email address). Forms here are
 * sent with fetch and without a page load, so Chrome and Edge do not reliably
 * notice a change by themselves. Firefox and Safari have no PasswordCredential:
 * they go by the form (autocomplete username / new-password) alone.
 */
export const offerToSavePassword = (loginName: string, password: string) => {
  const PasswordCredential = (window as { PasswordCredential?: PasswordCredentialConstructor }).PasswordCredential;
  if (!PasswordCredential || !loginName || !password) {
    return;
  }
  try {
    void navigator.credentials
      .store(new PasswordCredential({ id: loginName, name: loginName, password }))
      .catch(() => undefined);
  } catch {
    // Only an offer - the password is changed either way.
  }
};
