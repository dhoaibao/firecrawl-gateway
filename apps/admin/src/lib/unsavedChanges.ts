/** Edits on the mounted settings page, for actions the router blocker cannot see (Logout). */
let unsaved = false;

export function setUnsavedChanges(value: boolean) {
  unsaved = value;
}

export function hasUnsavedChanges(): boolean {
  return unsaved;
}

export function shouldBlockLeave(dirty: boolean, fromPath: string, toPath: string): boolean {
  return dirty && fromPath !== toPath;
}
