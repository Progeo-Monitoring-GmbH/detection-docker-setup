import 'bootstrap/dist/css/bootstrap.min.css';
import './Popup.css';
import { createRoot } from 'react-dom/client';
import { ext } from '../browserApi';
import { portalVaultPage } from '../config';
import { PopupController } from './controller';
import { browserEnv } from './env';
import { languageOf } from './messages';
import { Popup } from './Popup';

const language = languageOf(navigator.language);
document.documentElement.lang = language;

createRoot(document.getElementById('root')!).render(
  <Popup
    controller={new PopupController(browserEnv)}
    language={language}
    openPortal={() => {
      void ext().tabs.create({ url: portalVaultPage() });
      window.close();
    }}
    close={() => window.close()}
  />,
);
