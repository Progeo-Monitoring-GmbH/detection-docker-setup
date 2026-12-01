import type { Preview } from "@storybook/react-vite";
import React from "react";
import { I18nextProvider } from "react-i18next";
import i18n, { i18nReady } from "../src/i18n";
import "../scss/main.css";
import "../scss/style.scss";

const preview: Preview = {
  parameters: {
    controls: {
      matchers: {
        color: /(background|color)$/i,
        date: /Date$/i,
      },
    },
  },
  // The texts load as a chunk per language (src/i18n.jsx): wait for them.
  loaders: [async () => {
    await i18nReady;
    return {};
  }],
  decorators: [
    (Story) =>
      React.createElement(
        I18nextProvider,
        { i18n },
        React.createElement(
          "div",
          { style: { background: "var(--progeo-page-bg)", padding: 16 } },
          React.createElement(Story),
        ),
      ),
  ],
};

export default preview;
