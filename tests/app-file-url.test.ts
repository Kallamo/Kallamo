import { describe, expect, it } from 'vitest';
import { appFilePath, appFileUrl } from '../src/shared/app-file-url';

describe('app-file urls', () => {
  it('round-trips Windows and POSIX paths through the fixed host', () => {
    const windowsUrl = appFileUrl('C:\\Users\\Ana\\My Pictures\\cover #1.png');
    expect(windowsUrl).toBe('app-file://local/C%3A/Users/Ana/My%20Pictures/cover%20%231.png');
    expect(appFilePath(windowsUrl, { windows: true })).toBe('C:/Users/Ana/My Pictures/cover #1.png');

    const linuxUrl = appFileUrl('/home/ana/.config/Kallamo/portraits/50%.png');
    expect(appFilePath(linuxUrl, { windows: false })).toBe('/home/ana/.config/Kallamo/portraits/50%.png');
    expect(appFilePath(appFileUrl('/Users/Ana/a.png'), { windows: false })).toBe('/Users/Ana/a.png');
  });

  it('still reads the old host-less form as Chromium hands it over', () => {
    expect(appFilePath('app-file://c/Users/Ana/a.png', { windows: true })).toBe('c:/Users/Ana/a.png');
    expect(appFilePath('app-file://home/ana/a.png', { windows: false })).toBe('/home/ana/a.png');
    expect(appFilePath('app-file:///home/ana/a.png', { windows: false })).toBe('/home/ana/a.png');
  });

  it('rejects empty paths and other schemes', () => {
    expect(appFileUrl('')).toBeNull();
    expect(appFileUrl(null)).toBeNull();
    expect(appFilePath('https://example.com/a.png')).toBeNull();
    expect(appFilePath('not a url')).toBeNull();
  });
});
