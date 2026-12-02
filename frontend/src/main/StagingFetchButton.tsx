import { Spinner } from 'react-bootstrap';
import { CloudDownload } from 'react-bootstrap-icons';
import { useTranslation } from 'react-i18next';
import PillButton from '../components/ui/kit/PillButton';
import { useStagingFetch } from './useStagingFetch';

/**
 * "Fetch from staging" of the screen review - only on a server without the
 * screenshot container (no COMPOSE_PROFILES=e2e_screens, i.e. live): the
 * backend downloads the staging server's runs it lacks over SSH, in the
 * background; this asks every few seconds until it is done and then has the
 * runs reloaded (`onFetched`).
 */
const StagingFetchButton = ({ onFetched }: { onFetched: () => void }) => {
  const { t } = useTranslation();
  const { enabled, state, fetching, start } = useStagingFetch(onFetched);

  if (!enabled) {
    return null;
  }

  return (
    <PillButton
      label={
        fetching
          ? t('screens_fetch_running', { count: state?.runs?.length ?? 0 })
          : t('screens_fetch')
      }
      title={t('screens_fetch_hint')}
      icon={
        fetching ? <Spinner animation="border" size="sm" /> : <CloudDownload />
      }
      onClick={start}
      disabled={fetching}
      testId="screens-fetch"
    />
  );
};

export default StagingFetchButton;
