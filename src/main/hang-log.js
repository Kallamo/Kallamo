const { app, ipcMain } = require('electron');
const { Worker } = require('worker_threads');
const log = require('electron-log');

// A blocked main thread freezes every window and its own timers with it, so a worker
// notices the stall and writes it to the log file itself.
const STALL_MS = 5000;
const HEARTBEAT_MS = 1000;
const CHANNEL_BYTES = 128;
const RENDER_ERROR_CHARS = 4000;

const WATCHER = `
const { parentPort, workerData } = require('worker_threads');
const fs = require('fs');
const { file, stallMs, shared } = workerData;
const length = new Int32Array(shared, 0, 1);
const bytes = new Uint8Array(shared, 4);
const pad = (value, size = 2) => String(value).padStart(size, '0');
const stamp = date => date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate()) + ' '
  + pad(date.getHours()) + ':' + pad(date.getMinutes()) + ':' + pad(date.getSeconds()) + '.' + pad(date.getMilliseconds(), 3);
const write = (level, text) => {
  try { fs.appendFileSync(file, '[' + stamp(new Date()) + '] [' + level + ']  ' + text + '\\n'); } catch {}
};
let beat = Date.now();
let stalledSince = 0;
parentPort.on('message', () => {
  if (stalledSince) write('info', 'Main thread responding again after ' + ((Date.now() - stalledSince) / 1000).toFixed(1) + 's.');
  stalledSince = 0;
  beat = Date.now();
});
setInterval(() => {
  if (stalledSince || Date.now() - beat < stallMs) return;
  stalledSince = beat;
  const size = Atomics.load(length, 0);
  const channel = size ? Buffer.from(bytes.subarray(0, size)).toString() : '';
  write('warn', 'Main thread blocked for ' + stallMs / 1000 + 's' + (channel ? ' in ' + channel : '') + '.');
}, 500);
`;

function watchMainThread() {
  const shared = new SharedArrayBuffer(CHANNEL_BYTES);
  const length = new Int32Array(shared, 0, 1);
  const bytes = new Uint8Array(shared, 4);
  const handle = ipcMain.handle.bind(ipcMain);
  // Only the synchronous part of a handler can block the thread, so the name is cleared once it returns.
  ipcMain.handle = (channel, handler) => {
    const name = Buffer.from(String(channel)).subarray(0, CHANNEL_BYTES - 4);
    return handle(channel, (...args) => {
      bytes.set(name);
      Atomics.store(length, 0, name.length);
      try {
        return handler(...args);
      } finally {
        Atomics.store(length, 0, 0);
      }
    });
  };

  const worker = new Worker(WATCHER, { eval: true, workerData: { file: log.transports.file.getFile().path, stallMs: STALL_MS, shared } });
  worker.on('error', error => log.warn('The hang watcher stopped:', error));
  worker.unref();
  setInterval(() => worker.postMessage(0), HEARTBEAT_MS).unref();
}

function install() {
  try {
    watchMainThread();
  } catch (error) {
    log.warn('Could not start the hang watcher:', error);
  }

  app.on('browser-window-created', (event, window) => {
    let since = 0;
    window.on('unresponsive', () => {
      since = Date.now();
      log.warn('A window stopped responding.');
    });
    window.on('responsive', () => {
      if (since) log.info(`The window is responding again after ${((Date.now() - since) / 1000).toFixed(1)}s.`);
      since = 0;
    });
  });
  ipcMain.on('render-error', (event, details) => {
    const text = value => String(value || '').slice(0, RENDER_ERROR_CHARS);
    log.error(`The interface stopped on an error: ${text(details?.error)}\nComponents:${text(details?.componentStack)}`);
  });
  app.on('render-process-gone', (event, webContents, details) => {
    log.error(`A window's process ended: ${details.reason} (exit code ${details.exitCode}).`);
  });
  app.on('child-process-gone', (event, details) => {
    if (details.reason === 'clean-exit') return;
    log.error(`The ${details.name || details.serviceName || details.type} process ended: ${details.reason} (exit code ${details.exitCode}).`);
  });
}

module.exports = { install };
