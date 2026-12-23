import React from 'react';
import { RotateCw } from 'lucide-react';
import Button from './ui/Button';
import { DiscordIcon, GithubIcon } from './ui/BrandIcons';
import ErrorScene from './ErrorScene';
import WindowControls from './WindowControls';
import { Logotype } from '../logo';
import { DISCORD_URL } from '../features/workspaces/DiscordButton';

const ISSUES_URL = 'https://github.com/Kallamo/Kallamo/issues/new';
// Long enough for the lamp to finish coming on before the page goes away.
const RELOAD_DELAY_MS = 1400;
// A user name can have spaces, so it runs to the next slash when there is one.
const HOME_FOLDER = /((?:[a-z]:)?[\\/]+(?:users|home)[\\/]+)(?:[^\\/\r\n]+(?=[\\/])|[^\\/\s]+)/gi;

const reportLinkClass = 'inline-flex min-h-10 items-center gap-2 whitespace-nowrap rounded-control border border-border-default bg-surface-canvas/70 px-3.5 text-xs font-semibold text-text-secondary transition-colors hover:bg-surface-hover hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40';

// The issue is public, so the name of the user's folder stays out of it.
function issueUrl(message, version) {
  const text = message.replace(HOME_FOLDER, '$1...').slice(0, 600);
  const body = [
    '**What were you doing when it happened?**', '', '',
    '**Error**', '```', text, '```', '',
    `Kallamo ${version || '(unknown version)'}, ${navigator.platform}`,
  ].join('\n');
  return `${ISSUES_URL}?${new URLSearchParams({ title: `Error screen: ${text.split('\n')[0].slice(0, 100)}`, body })}`;
}

/** Sits above every provider, so what it shows cannot use the app context. */
export default class ErrorBoundary extends React.Component {
  state = { error: null, reloading: false, lampFrom: 0, version: '' };

  static getDerivedStateFromError(error) {
    return { error: error ?? new Error('Unknown error') };
  }

  componentDidCatch(error, info) {
    window.electronAPI?.reportRenderError?.({
      error: String(error?.stack || error),
      componentStack: String(info?.componentStack || ''),
    });
    // An error during startup would otherwise leave the window hidden behind the splash.
    window.electronAPI?.appReady?.();
    window.electronAPI?.getAppVersion?.().then(version => this.setState({ version })).catch(() => {});
  }

  reload = () => {
    const lamp = document.querySelector('.error-lamp');
    this.setState({ reloading: true, lampFrom: lamp ? Number(getComputedStyle(lamp).opacity) : 0 });
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    setTimeout(() => window.location.reload(), still ? 0 : RELOAD_DELAY_MS);
  };

  render() {
    const { error, reloading, lampFrom, version } = this.state;
    if (!error) return this.props.children;
    const message = String(error?.message || error);
    return (
      <div role="alert" className="fixed inset-0 overflow-hidden bg-surface-canvas font-sans">
        <ErrorScene lit={reloading} from={lampFrom} />
        <header className="absolute inset-x-0 top-0 flex h-10 items-center justify-between px-4">
          <div className="titlebar-drag absolute inset-0" />
          <Logotype height={20} className="text-text-secondary" />
          <div className="titlebar-nodrag z-10 flex items-center space-x-1">
            <WindowControls api={window.electronAPI} />
          </div>
        </header>
        <div className="pointer-events-none absolute inset-y-0 left-[44.5%] flex w-[30rem] max-w-[calc(55.5%-3rem)] flex-col items-start justify-center *:pointer-events-auto">
          <h1 className="text-[2rem] font-bold leading-tight tracking-tight text-text-primary">Something went wrong</h1>
          <p className="mt-3.5 text-pretty text-sm leading-relaxed text-text-secondary">
            Kallamo ran into an error and had to stop showing this screen. What you already saved is safe. Reload to keep going.
          </p>
          <div className="mt-6 w-full rounded-xl border border-tint/[0.09] bg-surface-canvas/85 px-4 py-3.5">
            <p className="line-clamp-3 select-text break-words font-mono text-[0.8125rem] leading-normal text-text-secondary">{message}</p>
            <p className="caption mt-2">The details were saved to main.log.</p>
          </div>
          <div className="mt-6 flex flex-wrap gap-2.5">
            <Button icon={RotateCw} loading={reloading} onClick={this.reload}>{reloading ? 'Reloading' : 'Reload'}</Button>
            <a href={issueUrl(message, version)} target="_blank" rel="noopener noreferrer" className={reportLinkClass}><GithubIcon />Report on GitHub</a>
            <a href={DISCORD_URL} target="_blank" rel="noopener noreferrer" className={reportLinkClass}><DiscordIcon />Report on Discord</a>
          </div>
        </div>
      </div>
    );
  }
}
