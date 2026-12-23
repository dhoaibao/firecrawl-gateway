import { useCallback, useEffect, useRef } from "react";
import { useBlocker, type BlockerFunction } from "react-router-dom";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { setUnsavedChanges, shouldBlockLeave } from "@/lib/unsavedChanges";

/** Warns before unsaved edits are lost. Render the returned dialog on the page. */
export function useUnsavedChanges(unsaved: boolean) {
  const leaving = useRef(false);
  const blocker = useBlocker(
    useCallback<BlockerFunction>(
      ({ currentLocation, nextLocation }) => {
        const block = shouldBlockLeave(unsaved, currentLocation.pathname, nextLocation.pathname);
        if (block) leaving.current = false;
        return block;
      },
      [unsaved],
    ),
  );

  useEffect(() => {
    if (!unsaved) return;
    // A refresh or a closed tab never reaches the router.
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    setUnsavedChanges(true);
    window.addEventListener("beforeunload", warn);
    return () => {
      setUnsavedChanges(false);
      window.removeEventListener("beforeunload", warn);
    };
  }, [unsaved]);

  return (
    <ConfirmDialog
      isOpen={blocker.state === "blocked"}
      title="Discard unsaved changes?"
      message="Your changes on this page have not been saved. Leaving discards them."
      confirmLabel="Discard changes"
      cancelLabel="Stay on page"
      onConfirm={() => {
        leaving.current = true;
        blocker.proceed?.();
      }}
      // The dialog also reports a close after a confirm; resetting then would cancel the leave.
      onCancel={() => {
        if (!leaving.current) blocker.reset?.();
      }}
    />
  );
}
