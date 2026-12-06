/** Set when the data was replaced by a restore (in this or another tab): saving what this tab
 *  still shows would write stale state over the restored data, so writes are refused until it
 *  reloads. */
let restored = false;

export const markRestored = () => {
  restored = true;
};
export const isRestored = () => restored;
export const RESTORED_MESSAGE = "Data was restored — reload this page before saving anything";
