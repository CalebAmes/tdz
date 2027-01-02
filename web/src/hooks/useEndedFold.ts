import { useDevicePref, writeDevicePref } from '../lib/devicePrefs.ts';

/** Whether the ended sessions are listed: one choice for the Sessions page, the Zone and zen mode, remembered on this device. */
export function useEndedFold(): { open: boolean; toggle: () => void } {
  const open = useDevicePref('tdz.ended.open') === '1';
  return { open, toggle: () => writeDevicePref('tdz.ended.open', open ? null : '1') };
}
