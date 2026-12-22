import { useMemo } from 'react';
import { useApp } from '../../context/AppContext';
import lighthouseSnow from '../../../assets/seasonal/lighthouse-snow.svg';
import { isExampleWorkspace } from '../workspaces/workspaceFormat';

export const CHRISTMAS_DEFAULTS = { on: true, workspaces: true, chat: true, writing: true, titleBar: true };

// Each place keeps its own choice while the main switch is off, so turning it back on restores them.
export const christmasPlaces = (stored) => {
  const look = { ...CHRISTMAS_DEFAULTS, ...stored };
  return Object.fromEntries(Object.entries(look).map(([place, value]) => [place, Boolean(look.on && value)]));
};

export function useChristmas() {
  const { settings } = useApp();
  const stored = settings?.interface?.christmas;
  return useMemo(() => christmasPlaces(stored), [stored]);
}

// The example's cover is copied into the user's data when it is created, so its winter version is swapped in on screen only.
export function winterCover(chat, path) {
  return isExampleWorkspace(chat) && path && path === chat.backgroundImage && /bg_image_\d+\.svg$/i.test(path) ? lighthouseSnow : null;
}
