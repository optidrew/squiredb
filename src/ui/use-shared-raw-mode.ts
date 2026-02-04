import { useEffect } from "react";
import { useStdin } from "ink";

let rawModeUsers = 0;

export function useSharedRawMode(enabled = true) {
  const { setRawMode } = useStdin();

  useEffect(() => {
    if (!enabled) return;
    rawModeUsers += 1;
    if (rawModeUsers === 1) {
      setRawMode(true);
    }

    return () => {
      rawModeUsers = Math.max(rawModeUsers - 1, 0);
      if (rawModeUsers === 0) {
        setRawMode(false);
      }
    };
  }, [enabled, setRawMode]);
}
