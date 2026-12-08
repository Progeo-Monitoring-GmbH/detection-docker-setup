import { ext } from './browserApi';
import { transport } from './portal';
import {
  deadlineOf,
  endSnapshot,
  IDLE_ALARM,
  readSnapshot,
  saveSnapshot,
} from './store';

/**
 * The background script (service worker in Chrome and Edge, event page in
 * Firefox). It has one task: lock the vault when its time is up while no
 * popup is open - forget the keys kept in storage.session and tell the
 * server.
 *
 * It takes no messages: no page and no other extension can ask it for
 * anything. Unlocking, looking up and filling all happen in the popup,
 * which only exists while the user has it open.
 */

const lockWhenLapsed = async () => {
  const snapshot = await readSnapshot();
  if (!snapshot) {
    return;
  }
  if (Date.now() >= deadlineOf(snapshot)) {
    await endSnapshot(snapshot, transport);
  } else {
    // Used again since the alarm was set: wake up at the new time.
    await saveSnapshot(snapshot);
  }
};

ext().alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === IDLE_ALARM) {
    void lockWhenLapsed();
  }
});
