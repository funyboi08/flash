const { contextBridge, ipcRenderer, webUtils } = require('electron');

const CALLS = ['state', 'set', 'pick-folder', 'code', 'forget', 'reveal', 'screen-access', 'preview', 'pair-answer', 'direct-answer',
  'send-files', 'choose-files', 'finder', 'network-access', 'bluetooth-access', 'outbox', 'outbox-cancel', 'outbox-choose', 'outbox-retry', 'outbox-close',
  'inbox', 'inbox-cancel', 'setup-step', 'setup-skip', 'setup-later', 'setup-done', 'folder-access'];
const SENDS = ['overlay-idle', 'overlay-spot'];
const EVENTS = ['state', 'phone', 'question', 'carry', 'progress', 'landed', 'failed', 'pairing', 'flash', 'screen', 'shown', 'outbox', 'inbox'];

contextBridge.exposeInMainWorld('flash', {
  call: (name, ...args) => (CALLS.includes(name) ? ipcRenderer.invoke(name, ...args) : Promise.reject(new Error(name))),
  send: (name, ...args) => { if (SENDS.includes(name)) ipcRenderer.send(name, ...args); },
  pathOf: (file) => webUtils.getPathForFile(file),
  on: (name, fn) => { if (EVENTS.includes(name)) ipcRenderer.on(name, (_e, data) => fn(data)); },
});

// The pages leave their background to macOS where it can make it, see glass.js.
const glass = process.argv.find((a) => a.startsWith('--glass='))?.slice(8);
if (glass) {
  const tell = () => { if (document.documentElement) document.documentElement.dataset.glass = glass; return !!document.documentElement; };
  if (!tell()) new MutationObserver((_m, o) => { if (tell()) o.disconnect(); }).observe(document, { childList: true });
}
