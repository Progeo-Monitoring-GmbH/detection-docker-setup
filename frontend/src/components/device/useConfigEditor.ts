import { useState } from 'react';
import { DEFAULT_CONFIG_PATH } from './deviceCommands';

/** The file editor of the "update" command (DeviceCommandsDialog): path, content and whether it is open. */
const useConfigEditor = () => {
  const [path, setPath] = useState(DEFAULT_CONFIG_PATH);
  const [content, setContent] = useState('');
  // The file editor ("Datei aktualisieren") only after "Config überschreiben".
  const [open, setOpen] = useState(false);

  /** A get_config result into the editor. */
  const edit = (config: { content: string; path?: string }) => {
    setPath(config.path || DEFAULT_CONFIG_PATH);
    setContent(config.content);
    setOpen(true);
  };

  /** Sent: not kept in the page longer than needed (it holds credentials). */
  const clear = () => {
    setContent('');
    setOpen(false);
  };

  return { path, setPath, content, setContent, open, setOpen, edit, clear };
};

export type ConfigEditor = ReturnType<typeof useConfigEditor>;

export default useConfigEditor;
