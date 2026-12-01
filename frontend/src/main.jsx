import React from 'react';
import ReactDOM from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import App from './App';
import i18n, { i18nReady } from './i18n';
import '../scss/main.css';
import '../scss/style.scss';

// First paint once the active language's texts are loaded (one small chunk),
// so no page ever shows translation keys. A failed load still renders - with
// keys - instead of a blank page.
i18nReady.finally(() => {
  ReactDOM.createRoot(document.getElementById('root')).render(
    <I18nextProvider i18n={i18n}>
      <App />
    </I18nextProvider>,
  );
});
