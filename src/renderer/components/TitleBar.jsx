import React from 'react';
import { ArrowUpCircle, ExternalLink, LibraryBig, Settings, Sparkles } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { Logotype } from '../logo';
import StringLights from '../features/seasonal/StringLights';
import { useChristmas } from '../features/seasonal/useChristmas';

const BAR_BUTTON = 'inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition-colors hover:bg-tint/10 hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 cursor-pointer';

export default function TitleBar({ onOpenSettings, onPreloadSettings, settingsActive, libraryActive, onOpenLibrary }) {
  const { electronAPI, setCurrentView, updateStatus, updateVersion, updateOutdatedUrl, updatePlatform, whatsNewState, openWhatsNew } = useApp();
  // Only systems that cannot update on their own get this; it stays until Kallamo runs the new version.
  const manualUpdate = updateStatus === 'outdated' && updateOutdatedUrl && updateVersion;
  const christmas = useChristmas();
  const whatsNewPill = whatsNewState?.pill && whatsNewState.version;

  return (
    <header className="absolute top-0 inset-x-0 flex justify-between items-center h-10 w-full px-2 select-none z-[60]">
      {/* No band of its own: each screen paints up to the window top, this only deepens it a little. */}
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 bg-gradient-to-b from-titlebar-shade via-titlebar-shade/30 via-70% to-transparent"></div>
      <div className="absolute inset-0 titlebar-drag z-0"></div>
      
      <div 
        onClick={() => setCurrentView('dashboard')}
        className="z-10 flex items-center ml-2 titlebar-nodrag cursor-pointer group"
        aria-label="Go to Dashboard"
        data-tooltip="Go to Dashboard"
      >
        <Logotype height={20} className="text-gray-300 group-hover:text-text-primary transition-all duration-300 ease-out transform group-hover:scale-[1.03] group-hover:-translate-y-[1px]" />
      </div>
      {christmas.titleBar && <StringLights className="mx-8 min-w-0 flex-1 self-start" />}

      <div className="z-10 flex space-x-1 items-center titlebar-nodrag pr-2">
        {whatsNewPill && (
          // News, not a task: quiet glass beside the accent update tag, which keeps its text when both show.
          <button
            type="button"
            onClick={() => openWhatsNew(true)}
            aria-label={`What's new in ${whatsNewState.version}`}
            data-tooltip={`See what changed in ${whatsNewState.version}`}
            className={`!mr-1.5 inline-flex h-[1.625rem] items-center gap-[0.4375rem] whitespace-nowrap rounded-full text-xs font-medium text-gray-300 ring-1 ring-inset ring-tint/10 backdrop-blur-md transition-colors hover:text-text-primary hover:ring-tint/[0.18] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 cursor-pointer bg-[color-mix(in_srgb,var(--theme-shade)_40%,transparent)] hover:bg-[color-mix(in_srgb,var(--theme-shade)_60%,transparent)] ${manualUpdate ? 'px-1.5' : 'pl-2 pr-2.5 max-[640px]:px-1.5'}`}
          >
            <Sparkles aria-hidden="true" className="h-3.5 w-3.5 text-accent" />
            {!manualUpdate && (
              <>
                <span className="max-[900px]:hidden">What&apos;s new in {whatsNewState.version}</span>
                <span className="hidden max-[900px]:inline max-[640px]:hidden">{whatsNewState.version}</span>
              </>
            )}
          </button>
        )}
        {manualUpdate && (
          <a
            href={updateOutdatedUrl}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={`Kallamo ${updateVersion} is available. Download for ${updatePlatform || 'your system'} on kallamo.com`}
            data-tooltip={`Download for ${updatePlatform || 'your system'} on kallamo.com`}
            className="group/update !mr-1.5 inline-flex h-[1.625rem] items-center gap-1.5 whitespace-nowrap rounded-full bg-accent/[0.13] pl-2 pr-2.5 text-xs font-semibold text-accent ring-1 ring-inset ring-accent/35 transition-colors hover:bg-accent/20 hover:ring-accent/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 max-[640px]:pr-2"
          >
            <ArrowUpCircle aria-hidden="true" className="h-3.5 w-3.5 group-hover/update:hidden" />
            <ExternalLink aria-hidden="true" className="hidden h-3.5 w-3.5 group-hover/update:block" />
            <span className="max-[900px]:hidden">Kallamo {updateVersion} is available</span>
            <span className="hidden max-[900px]:inline max-[640px]:hidden">{updateVersion} available</span>
          </a>
        )}
        {onOpenLibrary && (
          <button
            type="button"
            data-tour="titlebar-library"
            aria-current={libraryActive ? 'page' : undefined}
            onClick={onOpenLibrary}
            className={`${BAR_BUTTON} ${libraryActive ? 'bg-tint/[0.06] text-text-primary' : 'text-text-secondary'}`}
          >
            <LibraryBig aria-hidden="true" className={`h-3.5 w-3.5 ${libraryActive ? 'text-accent' : ''}`} />
            Library
          </button>
        )}
        {onOpenSettings && (
          <>
            <button
              type="button"
              data-tour="settings-button"
              onClick={onOpenSettings}
              onMouseEnter={onPreloadSettings}
              onFocus={onPreloadSettings}
              aria-pressed={settingsActive || undefined}
              className={`${BAR_BUTTON} ${settingsActive ? 'bg-tint/[0.06] text-text-primary' : 'text-text-secondary'}`}
            >
              <Settings aria-hidden="true" className={`h-3.5 w-3.5 ${settingsActive ? 'text-accent' : ''}`} />
              Settings
            </button>
            <span aria-hidden="true" className="mx-1.5 h-4 w-px bg-tint/10" />
          </>
        )}
        <button
          onClick={() => electronAPI.minimize()}
          className="p-1.5 hover:bg-gray-700/50 rounded-md transition-colors group cursor-pointer flex items-center justify-center"
          aria-label="Minimize"
          data-tooltip="Minimize"
        >
          <svg width="12" height="12" viewBox="0 0 12 12" fill="none" xmlns="http://www.w3.org/2000/svg">
            <path d="M1 6H11" stroke="currentColor" className="text-accent group-hover:text-text-primary transition-colors" strokeWidth="1.5" strokeLinecap="round" />
          </svg>
        </button>
        <button
          onClick={() => electronAPI.maximize()}
          className="p-1.5 hover:bg-gray-700/50 rounded-md transition-colors group cursor-pointer flex items-center justify-center"
          aria-label="Maximize"
          data-tooltip="Maximize"
        >
          <svg width="12" height="12" viewBox="0 0 12 12" fill="none" xmlns="http://www.w3.org/2000/svg">
            <rect x="1.5" y="1.5" width="9" height="9" stroke="currentColor" className="text-accent group-hover:text-text-primary transition-colors" strokeWidth="1.5" />
          </svg>
        </button>
        <button
          onClick={() => electronAPI.close()}
          className="p-1.5 hover:bg-danger-solid rounded-md transition-colors group cursor-pointer flex items-center justify-center"
          aria-label="Close"
          data-tooltip="Close"
        >
          <svg width="12" height="12" viewBox="0 0 12 12" fill="none" xmlns="http://www.w3.org/2000/svg">
            <path d="M2 2L10 10M10 2L2 10" stroke="currentColor" className="text-accent group-hover:text-text-primary transition-colors" strokeWidth="1.5" strokeLinecap="round" />
          </svg>
        </button>
      </div>
    </header>
  );
}
