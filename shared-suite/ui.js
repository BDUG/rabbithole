(function () {
  'use strict';

  const script = document.currentScript;
  const base = new URL('../../', script.src);
  const apps = window.SuiteApps || [];
  const app = apps.find((entry) =>
    location.pathname.startsWith(new URL(entry.id + '/', base).pathname),
  );
  const D = SuiteDisk;

  const el = (tag, attrs = {}, text) => {
    const node = document.createElement(tag);
    for (const [name, value] of Object.entries(attrs)) {
      node.setAttribute(name, value);
    }
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const countLabel = (count, singular, plural = singular + 's') =>
    count.toLocaleString() + ' ' + (count === 1 ? singular : plural);
  const suiteText = (source, fallback = source) =>
    window.TLALI18N?.t(source, fallback) ?? fallback;

  const isEditingTarget = (target) =>
    target instanceof Element &&
    (target.closest('input,textarea,select,[role="textbox"]') !== null ||
      target.isContentEditable);
  const suiteScriptLoads = new Map();
  function loadSuiteScript(globalName, source, label, isReady = () => true) {
    const existing = window[globalName];
    if (existing && isReady(existing)) {
      return Promise.resolve(existing);
    }
    if (existing) {
      try {
        delete window[globalName];
      } catch {}
      suiteScriptLoads.delete(globalName);
    }
    if (suiteScriptLoads.has(globalName)) {
      return suiteScriptLoads.get(globalName);
    }

    let loading;
    loading = new Promise((resolve, reject) => {
      const tag = document.createElement('script');
      tag.src = source;
      let settled = false;
      let timeout;

      const fail = (message) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        tag.remove();
        if (suiteScriptLoads.get(globalName) === loading) {
          suiteScriptLoads.delete(globalName);
        }
        reject(Error(message));
      };

      tag.onload = () => {
        if (settled) return;
        let library;
        try {
          library = window[globalName];
          if (!library || !isReady(library)) throw Error('API unavailable');
        } catch {
          fail(label + ' loaded without initializing. Retry the action.');
          return;
        }
        settled = true;
        clearTimeout(timeout);
        if (suiteScriptLoads.get(globalName) === loading) {
          suiteScriptLoads.delete(globalName);
        }
        resolve(library);
      };
      tag.onerror = () =>
        fail('Could not load ' + label + '. Retry the action.');
      timeout = setTimeout(
        () => fail('Loading ' + label + ' timed out. Retry the action.'),
        15000,
      );
      document.head.append(tag);
    });
    suiteScriptLoads.set(globalName, loading);
    return loading;
  }
let destination = 'computer';
let folder = '';
let mode = 'browse';
let pending = null;
let selected = new Set();
let refreshId = 0;
let diskReading = false;
let diskRefreshQueued = false;
let diskRefreshFocus = null;
let uploading = false;
let downloading = false;
let deleting = false;
let saving = false;
let navigating = false;
let creatingFolder = false;
let importing = false;
let archiveWorking = false;
let pickerInput = null;
let localInput = null;
let diskDialogOrigin = null;
let destinationPreferenceAvailable = true;
try {
  destination = localStorage.getItem('suite-export-destination-' + (app?.id || 'desktop')) || 'computer';
} catch {
  destinationPreferenceAvailable = false;
}
if (!['computer', 'disk'].includes(destination)) destination = 'computer';

const workspaceTarget = document.querySelector('main');
if (workspaceTarget) {
  if (!workspaceTarget.id) workspaceTarget.id = 'suite-main-content';
  if (!workspaceTarget.hasAttribute('tabindex')) workspaceTarget.tabIndex = -1;
  const skip = el(
    'a',
    { href: '#' + workspaceTarget.id, class: 'suite-skip-link' },
    'Skip to workspace',
  );
  skip.onclick = (event) => {
    event.preventDefault();
    workspaceTarget.focus();
    workspaceTarget.scrollIntoView({ block: 'nearest' });
  };
  document.body.prepend(skip);
}
const bar = el('div', {
  id: 'suite-tools',
  role: 'group',
  'aria-label': 'Suite navigation and files',
});
const home = el(
  'a',
  { href: base.href, title: 'Desktop', 'aria-label': 'Desktop' },
  '▦',
);
const open = el('button', { type: 'button', id: 'suite-disk-open' }, 'Virtual disk');
const target = el('select', {
  id: 'suite-export-target',
  'aria-label': 'Export destination',
});
for (const [value, text] of [['computer', 'Computer'], ['disk', 'Virtual disk']]) {
  target.append(el('option', { value }, text));
}
target.value = destination;
const targetStatus = el('span', {
  id: 'suite-export-target-status',
  role: 'status',
  'aria-live': 'polite',
  'aria-atomic': 'true',
});
const localizedText = (source) => window.TLALI18N?.t(source) || source;
target.setAttribute('aria-describedby', targetStatus.id);
if (!destinationPreferenceAvailable) {
  targetStatus.textContent = localizedText(
    'Stored destination unavailable; Computer is selected.',
  );
}
target.onchange = () => {
  destination = target.value;
  try {
    localStorage.setItem('suite-export-destination-' + (app?.id || 'desktop'), destination);
    targetStatus.textContent = '';
  } catch {
    targetStatus.textContent = localizedText(
      'Export choice may reset after reload.',
    );
  }
};
const share = el('button', { type: 'button', id: 'suite-share-pcs' }, 'Share between PCs');
const shareStatus = el('span', {
  id: 'suite-share-status',
  role: 'status',
  'aria-live': 'polite',
  'aria-atomic': 'true',
});
const setShareStatus = (message, isError = false) => {
  shareStatus.setAttribute('role', isError ? 'alert' : 'status');
  shareStatus.setAttribute('aria-live', isError ? 'assertive' : 'polite');
  shareStatus.style.color = isError ? 'var(--tlal-maroon, #8b1e3f)' : '';
  shareStatus.textContent = message;
};
async function wormhole() {
  const source = new URL(
      'rabbithole/shared-suite/wormhole.js?v=wormhole-error-announcements-20261213',
    base,
  ).href;
  return loadSuiteScript(
    'SuiteWormhole',
    source,
    'PC sharing',
    (library) => typeof library.files === 'function',
  );
}
let googleDriveLoading;
async function googleDrive() {
  if (!googleDriveLoading) {
    const serviceSource = new URL(
      'rabbithole/shared-suite/google-drive.js?v=google-drive-service-loader-20261213',
      base,
    ).href;
    const uiSource = new URL(
      'rabbithole/shared-suite/google-drive-ui.js?v=google-drive-config-retry-20261213',
      base,
    ).href;
    googleDriveLoading = loadSuiteScript(
      'SuiteGoogleDrive',
      serviceSource,
      'Google Drive service',
      (library) => typeof library.Client === 'function',
    )
      .then(() =>
        loadSuiteScript(
          'SuiteGoogleDriveUI',
          uiSource,
          'Google Drive',
          (library) => typeof library.open === 'function',
        ),
      )
      .catch((error) => {
        googleDriveLoading = null;
        throw error;
      });
  }
  return googleDriveLoading;
}
let googleIdentityLoading;
async function googleAccount() {
  if (!googleIdentityLoading) {
    const source = new URL(
      'rabbithole/shared-suite/google-identity.js?v=google-account-live-region-order-20261213',
      base,
    ).href;
    googleIdentityLoading = loadSuiteScript(
      'SuiteGoogleIdentity',
      source,
      'Google account',
      (library) => typeof library.open === 'function',
    ).catch((error) => {
      googleIdentityLoading = null;
      throw error;
    });
  }
  const library = await googleIdentityLoading;
  return library.open();
}
share.onclick = async () => {
  setShareStatus('Opening PC sharing…');
  share.disabled = true;
  share.setAttribute('aria-busy', 'true');
  try {
    (await wormhole()).files(share);
    setShareStatus('');
  } catch (error) {
    setShareStatus('Sharing unavailable: ' + errorMessage(error), true);
  } finally {
    share.disabled = false;
    share.removeAttribute('aria-busy');
  }
};
bar.append(home, open, share, shareStatus);
document.body.append(bar);
const chatClearance = () => {
  const bounds = bar.getBoundingClientRect();
  document.documentElement.style.setProperty(
    '--suite-tools-clearance',
    Math.max(0, innerHeight - bounds.top) + 'px',
  );
};
if (window.ResizeObserver) new ResizeObserver(chatClearance).observe(bar);
else window.addEventListener('resize', chatClearance);
chatClearance();
const desktopNavigation = document.querySelector('.desktop-header-links');
if (desktopNavigation) desktopNavigation.append(share, shareStatus);
if (app) {
  const exportButton = document.querySelector('#doExport') ||
    document.querySelector('#export') ||
    document.querySelector('#exportSvg');
  if (exportButton) {
    const options = el('span', {
      class: 'suite-export-options',
      role: 'group',
      'aria-label': 'Export options',
    });
    const label = el('label', {}, 'Destination ');
    label.append(target);
    exportButton.before(options);
    options.append(label, targetStatus);
    const sync = () => { options.hidden = exportButton.hidden; };
    new MutationObserver(sync).observe(exportButton, {
      attributes: true,
      attributeFilter: ['hidden'],
    });
    sync();
  }
}
if (app) {
  const brand = document.querySelector('.brand, .logo');
  if (brand) {
    const icon = el('img', {
      src: new URL(
        'rabbithole/assets/icons/' + app.id + '.svg?v=tlal-mockix-20261031',
        base,
      ).href,
      alt: '',
      class: 'suite-app-icon',
    });
    brand.prepend(icon);
  }
}
const dialog = el('dialog', {
  id: 'suite-disk-dialog',
  class: 'sd-dialog',
  'aria-labelledby': 'sd-title',
});
dialog.innerHTML = `
  <div class="sd-heading">
    <div>
      <div class="sd-eyebrow">SHARED WORKSPACE</div>
      <h2 id="sd-title">Virtual disk</h2>
    </div>
    <button type="button" id="sd-close" aria-label="Close virtual disk">×</button>
  </div>
  <p class="sd-note">Shared by all suite apps on this browser and address. Download important files for backup.</p>
  <div class="sd-toolbar">
    <button type="button" id="sd-up">↑ Up</button>
    <form id="sd-location-form">
      <input id="sd-location" aria-label="Disk folder" placeholder="Root folder">
      <button>Go</button>
    </form>
    <button type="button" id="sd-mkdir">New folder</button>
    <form id="sd-mkdir-form" hidden>
      <input id="sd-mkdir-name" aria-label="New folder name" placeholder="Folder name or relative path" required>
      <button class="sd-primary">Create folder</button>
      <button type="button" id="sd-mkdir-cancel">Cancel</button>
    </form>
    <button type="button" id="sd-upload">Upload files</button>
    <button type="button" id="sd-upload-folder">Upload folder</button>
    <input id="sd-upload-files" type="file" multiple hidden>
    <input id="sd-upload-directory" type="file" webkitdirectory multiple hidden>
  </div>
  <details id="sd-backup">
    <summary>Disk ZIP backup · all folders</summary>
    <p>Export the entire disk or review a ZIP before restoring. Backups preserve binary files and empty folders.</p>
    <div class="sd-toolbar">
      <button type="button" id="sd-backup-export">Export disk ZIP</button>
      <button type="button" id="sd-backup-import">Import disk ZIP</button>
      <button type="button" id="sd-backup-selected">Import selected ZIP</button>
      <input id="sd-backup-file" type="file" accept=".zip,application/zip" hidden>
    </div>
    <div id="sd-backup-preview" hidden>
      <p id="sd-backup-summary"></p>
      <label>Restore policy<select id="sd-backup-policy">
        <option value="keep">Keep existing files (merge)</option>
        <option value="overwrite">Overwrite matching files (merge)</option>
        <option value="replace">Replace entire disk</option>
      </select></label>
      <p>File/folder type conflicts require renaming or replacing the disk. Restore is atomic; changed disks require a fresh preview.</p>
      <div class="sd-toolbar">
        <button type="button" class="sd-primary" id="sd-backup-apply">Apply disk restore</button>
        <button type="button" id="sd-backup-cancel">Discard restore</button>
      </div>
    </div>
  </details>
  <div id="sd-import-controls">
    <label>Import into<select id="sd-import-target"></select></label>
    <label id="sd-scope-label" hidden>Architecture model<select id="sd-scope">
      <option value="metamodel">Meta model</option>
      <option value="instances">Instance model</option>
      <option value="both">Both models</option>
    </select></label>
    <p id="sd-format-hint"></p>
  </div>
  <div id="sd-list" role="group" aria-label="Virtual disk contents"></div>
  <form id="sd-save-form">
    <label>File name / relative path<input id="sd-filename" required maxlength="512"></label>
    <button class="sd-primary">Save to virtual disk</button>
  </form>
  <div id="sd-actions">
    <button type="button" id="sd-import" class="sd-primary">Import selected</button>
    <button type="button" id="sd-import-folder">Import this folder</button>
    <button type="button" id="sd-download">Download selected</button>
    <button type="button" id="sd-delete">Delete selected</button>
  </div>
  <p id="sd-status" role="status" aria-live="polite"></p>
`;
document.body.append(dialog);
const q = (selector) => dialog.querySelector(selector);
dialog.addEventListener('keydown', (event) => event.stopPropagation());
bar.addEventListener('keydown', (event) => event.stopPropagation());
let uploadFailureOrigin = null;
function uploadLimitError(error) {
  const message = String(error?.message || error || '');
  const isLimitError = /(?:too many|at most|exceeds?|more than|maximum|up to|limit)[^\n]{0,90}(?:files|examples|entries|attachments)|(?:files|examples|entries|attachments)[^\n]{0,90}(?:exceeds?|too many|limit|maximum)/i;
  if (!isLimitError.test(message)) return false;

  let failure = document.getElementById('suite-upload-error');
  if (!failure) {
    failure = el('dialog', {
      id: 'suite-upload-error',
      role: 'alertdialog',
      'aria-labelledby': 'suite-upload-error-title',
      'aria-describedby': 'suite-upload-error-detail',
    });
    const title = el('h2', { id: 'suite-upload-error-title' }, 'File upload limit exceeded');
    const detail = el('p', { id: 'suite-upload-error-detail' });
    const hint = el(
      'p',
      {},
      'Choose fewer files or a smaller folder, then try again. Check the current contents before retrying a partially completed upload.',
    );
    const close = el('button', { type: 'button' }, 'Close');
    close.onclick = () => failure.close();
    failure.addEventListener('close', () => {
      const origin = uploadFailureOrigin;
      uploadFailureOrigin = null;
      const originIsAvailable =
        origin?.isConnected &&
        !origin.matches(':disabled') &&
        origin.getClientRects().length > 0 &&
        !origin.closest('[inert]');
      const target = originIsAvailable
        ? origin
        : document.querySelector('dialog[open]')
          ? null
          : open;
      const topDialog = [...document.querySelectorAll('dialog[open]')].at(-1);
      if (
        target?.isConnected &&
        !target.matches(':disabled') &&
        target.getClientRects().length > 0 &&
        (!topDialog || topDialog.contains(target))
      ) {
        target.focus({ preventScroll: true });
      }
    });
    failure.append(title, detail, hint, close);
    failure.addEventListener('keydown', (event) => event.stopPropagation());
    document.body.append(failure);
  }
  failure.querySelector('#suite-upload-error-detail').textContent = message;
  if (!failure.open) {
    uploadFailureOrigin = document.activeElement;
    failure.showModal();
    failure.querySelector('button').focus({ preventScroll: true });
  }
  return true;
}
function status(text, error = false) {
  if (error) uploadLimitError(text);
  const output = q('#sd-status');
  output.classList.toggle('sd-error', error);
  output.setAttribute('role', error ? 'alert' : 'status');
  output.setAttribute('aria-live', error ? 'assertive' : 'polite');
  output.textContent = text;
}
const errorMessage = (error) => error?.message || String(error);
async function action(fn) {
  try {
    await fn();
  } catch (error) {
    status(errorMessage(error), true);
  }
}
function supported(entry, input) {
  if (!input?.accept) return true;
  const name = entry.path.slice(entry.path.lastIndexOf('/') + 1).toLowerCase();
  const dot = name.lastIndexOf('.');
  const extension = dot < 0 ? '' : name.slice(dot);
  const type = entry.type || '';
  return input.accept.toLowerCase().split(',').some((specifier) => {
    const accept = specifier.trim();
    return (
      accept === extension ||
      accept === type ||
      (accept.endsWith('/*') && type.startsWith(accept.slice(0, -1)))
    );
  });
}
function chosenInput() {
  return app && document.getElementById(q('#sd-import-target').value);
}
function diskOperationBusy() {
  return (
    diskReading ||
    uploading ||
    downloading ||
    deleting ||
    saving ||
    navigating ||
    creatingFolder ||
    importing ||
    archiveWorking
  );
}
function updateActions() {
  const busy = diskOperationBusy();
  const input = chosenInput();
  const isFolderImporter = input?.hasAttribute('webkitdirectory');
  const visibleEntries = matchingEntries().slice(diskOffset, diskOffset + diskPageSize);
  const visiblePaths = new Set(visibleEntries.map((entry) => entry.path));
  const outsideView = [...selected].filter((path) => !visiblePaths.has(path)).length;
  const selectedEntries = diskEntries.filter((entry) => selected.has(entry.path));
  const selectedFiles = selectedEntries.filter((entry) => entry.kind === 'file');
  const folderCount = selectedEntries.length - selectedFiles.length;
  const unsupportedCount = input && mode !== 'save'
    ? selectedFiles.filter((entry) => !supported(entry, input)).length
    : 0;

  selectionCount.textContent =
    countLabel(selected.size, 'item') +
    ' selected in this folder' +
    (outsideView
      ? ' · ' + countLabel(outsideView, 'item') + ' selected outside this view and still included in actions'
      : '') +
    (folderCount ? ' · Open folders to import their files' : '') +
    (unsupportedCount ? ' · ' + unsupportedCount + ' not supported by this importer' : '');
  const browsing = mode !== 'save';
  selectionCount.hidden = !browsing;
  selectMatching.hidden = !browsing;
  clearSelected.hidden = !browsing;
  q('#sd-actions').hidden = !browsing;
  q('#sd-upload').hidden = !browsing;
  q('#sd-upload-folder').hidden = !browsing;

  const importButton = q('#sd-import');
  const importNeedsOneFile = input && !input.multiple && selected.size !== 1;
  importButton.disabled =
    busy ||
    !input ||
    !selected.size ||
    isFolderImporter ||
    folderCount > 0 ||
    unsupportedCount > 0 ||
    importNeedsOneFile;
  importButton.title = folderCount
    ? 'Open folders to select their files.'
    : unsupportedCount
      ? 'Remove unsupported files from the selection to import.'
      : '';
  q('#sd-import-folder').hidden = !browsing || !isFolderImporter;
  q('#sd-import-folder').disabled = busy;
  q('#sd-download').disabled = busy || !selected.size;
  q('#sd-delete').disabled = busy || !selected.size;

  q('#sd-list').inert = busy;
  diskFilters.inert = busy;
  diskPages.inert = busy;
  q('#sd-backup').inert = busy;
  q('#sd-import-controls').inert = busy;
  q('#sd-save-form').inert = busy;
  q('#sd-actions').inert = busy;
  q('#sd-up').disabled = busy || !folder;
  q('#sd-location-form').inert = busy;
  q('#sd-mkdir').disabled = busy;
  q('#sd-mkdir-form').inert = busy;
  q('#sd-upload').disabled = busy;
  q('#sd-upload-folder').disabled = busy;
  q('#sd-close').disabled = busy;
  for (const id of ['#sd-backup-export', '#sd-backup-import', '#sd-backup-selected', '#sd-backup-apply']) {
    q(id).disabled = busy;
  }
}
function readers() {
  const inputs = [...document.querySelectorAll('input[type="file"]')].filter(
    (input) => !dialog.contains(input),
  );
  return inputs.map((input, index) => {
    if (!input.id) input.id = 'suite-reader-' + index;
    const registered = app?.imports.find(([id]) => id === input.id)?.[1];
    const label =
      input.dataset.diskLabel ||
      registered ||
      input.getAttribute('aria-label') ||
      input.labels?.[0]?.textContent.trim() ||
      input.id;
    return [input.id, label];
  });
}
function importControls() {
  const select = q('#sd-import-target');
  const importers = readers();
  select.replaceChildren();
  for (const [id, label] of importers) {
    const input = document.getElementById(id);
    if (!input) continue;
    select.append(el('option', { value: id }, input.dataset.diskLabel || label));
  }
  const canImport = !!app && mode !== 'save' && importers.length > 0;
  q('#sd-import-controls').hidden = !canImport;
  q('#sd-import').hidden = !canImport;
  q('#sd-import-folder').hidden = true;
  if (pickerInput) select.value = pickerInput.id;
  q('#sd-scope-label').hidden = true;
  select.onchange = () => {
    selected.clear();
    renderEntries();
  };
}
let diskEntries = [],
  diskOffset = 0,
  listingFolder = null;
const diskPageSize = 100;
const diskPages = el("div", { class: "sd-toolbar" }),
  diskRange = el("span", { role: "status", id: "sd-page-range" });
const diskPrevious = el(
    "button",
    { type: "button", id: "sd-page-prev" },
    "Previous items",
  ),
  diskNext = el("button", { type: "button", id: "sd-page-next" }, "Next items");
diskPages.append(diskPrevious, diskRange, diskNext);
diskPages.hidden = true;
q("#sd-list").before(diskPages);
const diskLoading = el(
  "p",
  { id: "sd-loading", role: "status" },
  "Loading folder…",
);
diskLoading.hidden = true;
q("#sd-list").before(diskLoading);
const selectionCount = el("p", { id: "sd-selection-count", role: "status" });
q("#sd-actions").before(selectionCount);
function flushDiskSearch() {
  if (!diskSearchTimer) return;
  clearTimeout(diskSearchTimer);
  diskSearchTimer = 0;
  renderEntries();
}
diskPrevious.onclick = () => {
  flushDiskSearch();
  if (diskPrevious.disabled) return;
  diskOffset = Math.max(0, diskOffset - diskPageSize);
  renderEntries();
  q("#sd-list").scrollTop = 0;
  handoffDiskPageFocus(diskPrevious, diskNext);
};
diskNext.onclick = () => {
  flushDiskSearch();
  if (diskNext.disabled) return;
  diskOffset += diskPageSize;
  renderEntries();
  q("#sd-list").scrollTop = 0;
  handoffDiskPageFocus(diskNext, diskPrevious);
};
const diskSearch = el("input", {
  id: "sd-search",
  type: "search",
  "aria-label": "Search current virtual disk folder",
  placeholder: "Search this folder by name, type or app…",
});
function handoffDiskPageFocus(clicked, opposite) {
  if (!clicked.disabled && !diskPages.hidden) return;
  const target = !opposite.disabled && !diskPages.hidden ? opposite : diskSearch;
  target.focus({ preventScroll: true });
}
const selectMatching = el(
    "button",
    { id: "sd-select-matching", type: "button" },
    "Select matching items",
  ),
  clearSelected = el(
    "button",
    { id: "sd-clear-selection", type: "button" },
    "Clear selection",
  ),
  diskMatchCount = el("span", { id: "sd-match-count", role: "status" }),
  diskFilters = el("div", { class: "sd-toolbar" });
const diskSort = el("select", {
  id: "sd-sort",
  "aria-label": "Sort virtual disk items",
});
for (const [value, label] of [
  ["name", "Name A–Z"],
  ["name-desc", "Name Z–A"],
  ["newest", "Recently modified"],
  ["largest", "Largest files"],
  ["type", "File type"],
])
  diskSort.append(el("option", { value }, label));
const diskSortStatus = el("span", {
  id: "sd-sort-status",
  role: "status",
  "aria-live": "polite",
  "aria-atomic": "true",
});
diskSort.setAttribute("aria-describedby", diskSortStatus.id);
const storageUnavailableMessage = () =>
  localizedText("Settings apply in this tab; browser storage is unavailable.");
try {
  const saved = localStorage.getItem("suite-disk-sort");
  if ([...diskSort.options].some((option) => option.value === saved))
    diskSort.value = saved;
} catch {
  diskSortStatus.textContent = storageUnavailableMessage();
}
diskFilters.append(
  diskSearch,
  diskSort,
  diskSortStatus,
  selectMatching,
  clearSelected,
  diskMatchCount,
);
diskPages.before(diskFilters);
const diskMetadata = new WeakMap(),
  compareNames = new Intl.Collator(undefined, { numeric: true }).compare;
function entryMetadata(entry) {
  let value = diskMetadata.get(entry);
  if (!value) {
    const name = entry.path.split("/").pop(),
      type = entry.type || name.split(".").pop() || "";
    value = {
      name,
      type,
      text: [name, entry.kind, entry.type, entry.app]
        .join(" ")
        .normalize("NFKC")
        .toLowerCase(),
    };
    diskMetadata.set(entry, value);
  }
  return value;
}
let diskFilterCache = null,
  diskSearchTimer = 0;
function matchingEntries() {
  const query = diskSearch.value.trim().normalize("NFKC").toLowerCase(),
    sort = diskSort.value;
  if (
    !diskFilterCache ||
    diskFilterCache.entries !== diskEntries ||
    diskFilterCache.query !== query ||
    diskFilterCache.sort !== sort
  ) {
    const terms = query.split(/\s+/).filter(Boolean),
      rows = diskEntries.filter((entry) =>
        terms.every((term) => entryMetadata(entry).text.includes(term)),
      );
    rows.sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === "folder" ? -1 : 1;
      const left = entryMetadata(a),
        right = entryMetadata(b),
        name = compareNames(left.name, right.name);
      if (sort === "name-desc") return -name;
      if (sort === "newest")
        return (b.modified || 0) - (a.modified || 0) || name;
      if (sort === "largest" && a.kind === "file")
        return (b.size || 0) - (a.size || 0) || name;
      if (sort === "type") return compareNames(left.type, right.type) || name;
      return name;
    });
    diskFilterCache = { entries: diskEntries, query, sort, rows };
  }
  return diskFilterCache.rows;
}
diskSort.onchange = () => {
  diskOffset = 0;
  try {
    localStorage.setItem("suite-disk-sort", diskSort.value);
    diskSortStatus.textContent = "";
  } catch {
    diskSortStatus.textContent = storageUnavailableMessage();
  }
  renderEntries();
};
function syncDiskSelection() {
  for (const row of q("#sd-list").querySelectorAll(".sd-row")) {
    const path = row.querySelector("[data-path]").dataset.path;
    row.querySelector("input").checked = selected.has(path);
    row.classList.toggle("sd-selected", selected.has(path));
  }
  clearSelected.disabled = !selected.size;
  updateActions();
}
diskSearch.oninput = () => {
  diskOffset = 0;
  clearTimeout(diskSearchTimer);
  q('#sd-list').setAttribute('aria-busy', 'true');
  diskSearchTimer = setTimeout(() => {
    diskSearchTimer = 0;
    renderEntries();
  }, 120);
};
selectMatching.onclick = () => {
  for (const entry of matchingEntries()) selected.add(entry.path);
  syncDiskSelection();
};
clearSelected.onclick = () => {
  selected.clear();
  syncDiskSelection();
  (selectMatching.disabled ? diskSearch : selectMatching).focus({
    preventScroll: true,
  });
};
const diskHelp = el(
  'p',
  { class: 'sd-keyboard-help' },
  'Keyboard: Ctrl/⌘+F searches this folder. Use arrow keys to browse; ' +
    'Ctrl/⌘+A selects all matches from a file row. Alt+↑ opens the parent folder.',
);
q('#sd-list').before(diskHelp);
dialog.addEventListener('keydown', (event) => {
  if (event.defaultPrevented) return;

  if (
    (event.ctrlKey || event.metaKey) &&
    !event.altKey &&
    event.key.toLowerCase() === 'f'
  ) {
    event.preventDefault();
    diskSearch.focus();
    diskSearch.select();
    return;
  }

  if (event.altKey && event.key === 'ArrowUp') {
    event.preventDefault();
    if (!q('#sd-up').disabled) q('#sd-up').click();
    return;
  }

  if (event.target === diskSearch && event.key === 'ArrowDown') {
    flushDiskSearch();
    const first = q('#sd-list').querySelector('.sd-entry');
    if (first) {
      event.preventDefault();
      first.focus();
    }
    return;
  }

  const row = event.target.closest?.('.sd-row');
  if (!row || !q('#sd-list').contains(row) || diskReading) return;

  const isCheckbox = event.target.matches('input[type="checkbox"]');
  const isEntry = event.target.matches('.sd-entry');
  if (
    (event.ctrlKey || event.metaKey) &&
    event.key.toLowerCase() === 'a' &&
    (isEntry || isCheckbox)
  ) {
    event.preventDefault();
    selectMatching.click();
    return;
  }

  const rowNavigationKeys = ['ArrowUp', 'ArrowDown', 'Home', 'End'];
  if (
    event.ctrlKey ||
    event.metaKey ||
    event.altKey ||
    !rowNavigationKeys.includes(event.key)
  ) return;

  const rows = [...q('#sd-list').querySelectorAll('.sd-row')];
  const index = rows.indexOf(row);
  const next = event.key === 'Home'
    ? 0
    : event.key === 'End'
      ? rows.length - 1
      : Math.max(
          0,
          Math.min(
            rows.length - 1,
            index + (event.key === 'ArrowDown' ? 1 : -1),
          ),
        );

  if (next === index) return;
  event.preventDefault();
  rows[next]
    ?.querySelector(isCheckbox ? 'input[type="checkbox"]' : '.sd-entry')
    ?.focus();
});
function renderEntries() {
  clearTimeout(diskSearchTimer);
  diskSearchTimer = 0;
  const entries = matchingEntries();
  diskOffset = Math.min(
    diskOffset,
    Math.max(0, Math.ceil(entries.length / diskPageSize) - 1) * diskPageSize,
  );
  selectMatching.disabled = !entries.length;
  clearSelected.disabled = !selected.size;
  const itemCount = diskEntries.length === 1 ? "item" : "items";
  diskMatchCount.textContent =
    entries.length + " of " + diskEntries.length + " " + itemCount + " in this folder";
  q("#sd-location").value = folder;
  q("#sd-up").disabled = !folder;
  const input = chosenInput();
  const directoryImport = input?.hasAttribute("webkitdirectory");
  const acceptedTypes = input?.accept;
  q("#sd-format-hint").textContent = app && mode !== "save"
    ? directoryImport
      ? "Import the current folder with its complete subfolder structure." +
        (acceptedTypes
          ? " Every file must match " + acceptedTypes + "; unsupported files prevent the import."
          : "")
      : "Supported: " + (acceptedTypes || "files supported by this importer")
    : "";
  const list = q("#sd-list");
  if (!diskReading) list.setAttribute('aria-busy', 'false');
  list.replaceChildren();
  if (!entries.length)
    list.append(
      el(
        "p",
        { class: "sd-empty" },
        diskEntries.length
          ? "No items match this search. Clear the search to show the folder."
          : mode === "save"
            ? "This folder is empty. Enter a file name below to save here, or create a folder first."
            : "This folder is empty. Export from an app or upload files to get started.",
      ),
    );
  for (const entry of entries.slice(diskOffset, diskOffset + diskPageSize)) {
    const row = el("div", {
        class:
          "sd-row" +
          (entry.kind === "file" &&
          mode !== "save" &&
          input &&
          !supported(entry, input)
            ? " sd-unsupported"
            : ""),
      }),
      check = el("input", {
        type: "checkbox",
        "aria-label": "Select " + entry.path,
      });
    check.hidden = mode === "save";
    check.checked = selected.has(entry.path);
    row.classList.toggle("sd-selected",check.checked);
    check.onchange = () => {
      if (check.checked) selected.add(entry.path);
      else selected.delete(entry.path);
      syncDiskSelection();
      if (entry.kind === "file" && mode !== "save") name.setAttribute("aria-pressed", String(check.checked));
    };
    const name = el(
      "button",
      { type: "button", class: "sd-entry", "data-path": entry.path },
      (entry.kind === "folder" ? "▰  " : "▱  ") + entry.path.split("/").pop(),
    );
    const entryName = entry.path.split("/").pop();
    name.setAttribute(
      "aria-label",
      entry.kind === "folder"
        ? "Open folder " + entryName
        : mode === "save"
          ? "Use file name " + entryName
          : "Toggle selection for " + entryName,
    );
    if (entry.kind === "file" && mode !== "save") name.setAttribute("aria-pressed", String(check.checked));
    name.onclick = () => {
      if (entry.kind === "folder") {
        action(() => navigateFolder(entry.path, { focus: true }));
      } else if (mode === "save") {
        q("#sd-filename").value = entry.path.split("/").pop();
      } else {
        check.checked = !check.checked;
        check.onchange();
      }
    };
    const detail = el(
      "span",
      { class: "sd-detail" },
      entry.kind === "folder"
        ? "Folder"
        : (entry.size < 1024
            ? entry.size + " B"
            : (entry.size / 1024).toFixed(1) + " KB") +
            " · " +
            (apps.find((a) => a.id === entry.app)?.name || "Uploaded file"),
    );
    row.append(check, name, detail);
    list.append(row);
  }
  updateActions();
  diskOffset = Math.min(
    diskOffset,
    Math.max(0, Math.ceil(entries.length / diskPageSize) - 1) * diskPageSize,
  );
  diskPrevious.disabled = diskOffset === 0;
  diskNext.disabled = diskOffset + diskPageSize >= entries.length;
  diskRange.textContent = entries.length
    ? diskOffset +
      1 +
      "–" +
      Math.min(diskOffset + diskPageSize, entries.length) +
      " of " +
      entries.length +
      " items"
    : "No items";
  diskPages.hidden = entries.length <= diskPageSize;
}
function rememberDiskRefreshFocus() {
  if (diskRefreshFocus) return;
  const active = document.activeElement;
  const activeRow = active?.closest?.("#sd-list .sd-row");
  if (!activeRow) return;
  const rows = [...q("#sd-list").querySelectorAll(".sd-row")];
  diskRefreshFocus = {
    path: activeRow.querySelector(".sd-entry")?.dataset.path || "",
    index: rows.indexOf(activeRow),
    checkbox: active.matches('input[type="checkbox"]'),
    original: active,
  };
}
function restoreDiskRefreshFocus() {
  const previous = diskRefreshFocus;
  diskRefreshFocus = null;
  if (!previous || !dialog.open) return;
  const active = document.activeElement;
  if (
    active !== document.body &&
    active !== dialog &&
    active !== previous.original &&
    active?.isConnected &&
    !active.closest?.("[inert]")
  ) return;
  const rows = [...q("#sd-list").querySelectorAll(".sd-row")];
  const row =
    rows.find((item) => item.querySelector(".sd-entry")?.dataset.path === previous.path) ||
    rows[Math.min(previous.index, rows.length - 1)];
  const target = row?.querySelector(
    previous.checkbox ? 'input[type="checkbox"]' : ".sd-entry",
  );
  (target && !target.disabled ? target : diskSearch).focus({ preventScroll: true });
}
async function refresh() {
  const id = ++refreshId;
  clearTimeout(diskSearchTimer);
  diskSearchTimer = 0;
  rememberDiskRefreshFocus();
  diskReading = true;
  diskFilters.inert = true;
  diskPages.inert = true;
  q("#sd-list").inert = true;
  updateActions();
  q("#sd-list").setAttribute("aria-busy", "true");
  diskLoading.hidden = false;
  try {
    const entries = await D.list(folder);
    if (id !== refreshId) return;
    if (listingFolder !== folder) {
      diskOffset = 0;
      listingFolder = folder;
      diskSearch.value = "";
    }
    diskEntries = entries;
    diskOffset = Math.min(
      diskOffset,
      Math.max(0, Math.ceil(entries.length / diskPageSize) - 1) * diskPageSize,
    );
    const paths = new Set(entries.map((entry) => entry.path));
    for (const path of selected) if (!paths.has(path)) selected.delete(path);
    renderEntries();
  } catch (error) {
    if (id === refreshId && listingFolder !== null && folder !== listingFolder) {
      folder = listingFolder;
      renderEntries();
    }
    throw error;
  } finally {
    if (id === refreshId) {
      q("#sd-list").setAttribute("aria-busy", "false");
      diskLoading.hidden = true;
      diskReading = false;
      finishDiskOperation();
    }
  }
}
async function navigateFolder(next, { focus = false } = {}) {
  const previousFolder = folder;
  const previousSelection = new Set(selected);
  folder = next;
  selected.clear();
  try {
    await refresh();
    if (focus) q("#sd-location").focus();
  } catch (error) {
    folder = previousFolder;
    selected.clear();
    for (const path of previousSelection) selected.add(path);
    renderEntries();
    if (focus) {
      const source = [...q("#sd-list").querySelectorAll(".sd-entry")]
        .find(button => button.dataset.path === next);
      (source || diskSearch).focus({ preventScroll: true });
    }
    throw error;
  }
}
function finishDiskOperation() {
  updateActions();
  if (diskOperationBusy()) return;
  const shouldRefresh = diskRefreshQueued && dialog.open;
  diskRefreshQueued = false;
  if (shouldRefresh) {
    action(refresh);
    return;
  }
  restoreDiskRefreshFocus();
}
async function show(nextMode = 'browse', file = null, input = null) {
  if (!dialog.open) diskDialogOrigin = document.activeElement;
  pickerInput = input;
  mode = nextMode;
  pending = file;
  q('#sd-backup').hidden = mode === 'save';
  selected.clear();
  status('');
  q('#sd-title').textContent = mode === 'save' ? 'Save to virtual disk' : 'Virtual disk';
  q('#sd-save-form').hidden = mode !== 'save';
  q('#sd-upload').hidden = mode === 'save';
  q('#sd-upload-folder').hidden = mode === 'save';
  q('#sd-mkdir').hidden = false;
  q('#sd-mkdir-form').hidden = true;
  q('#sd-mkdir-name').value = '';
  importControls();
  if (file) q('#sd-filename').value = file.name;
  if (!dialog.open) dialog.showModal();
  await action(refresh);
  if (mode === 'save') q('#sd-filename').focus();
  else diskSearch.focus({ preventScroll: true });
}
function close() {
  if (diskOperationBusy()) {
    status('Wait for the current disk operation to finish.');
    return;
  }
  dialog.close();
  pending = null;
}
dialog.addEventListener('close', () => {
  if (dialog.open) return;
  clearTimeout(diskSearchTimer);
  diskSearchTimer = 0;
  q('#sd-list').setAttribute('aria-busy', 'false');
  const origin = diskDialogOrigin;
  diskDialogOrigin = null;
  if (
    origin?.isConnected &&
    origin.getClientRects().length &&
    !origin.matches(':disabled') &&
    !origin.closest('[inert]')
  ) {
    origin.focus({ preventScroll: true });
  } else {
    open.focus({ preventScroll: true });
  }
});
q('#sd-close').onclick = close;
dialog.addEventListener('cancel', (event) => {
  if (diskOperationBusy()) {
    event.preventDefault();
    status('Wait for the current disk operation to finish.');
    return;
  }
  pending = null;
});
open.onclick = () => show();
q('#sd-up').onclick = () =>
  action(() => navigateFolder(folder.split('/').slice(0, -1).join('/')));
q('#sd-location-form').onsubmit = (event) => {
  event.preventDefault();
  action(async () => {
    if (diskOperationBusy()) {
      status('Wait for the current disk operation to finish.');
      return;
    }
    const form = q('#sd-location-form'), button = form.querySelector('button');
    const idleLabel = button.textContent, next = q('#sd-location').value;
    navigating = true;
    button.textContent = 'Opening…';
    updateActions();
    status('Opening folder…');
    try {
      D.path(next, true);
      if (next && (await D.get(next))?.kind !== 'folder') throw Error('Folder does not exist.');
      await navigateFolder(next);
    } finally {
      navigating = false;
      button.textContent = idleLabel;
      finishDiskOperation();
    }
  });
};
q('#sd-mkdir').onclick = () => {
  q('#sd-mkdir').hidden = true;
  q('#sd-mkdir-form').hidden = false;
  q('#sd-mkdir-name').value = '';
  q('#sd-mkdir-name').focus();
};
q('#sd-mkdir-cancel').onclick = () => {
  q('#sd-mkdir-form').hidden = true;
  q('#sd-mkdir').hidden = false;
  q('#sd-mkdir').focus();
};
q('#sd-mkdir-name').onkeydown = (event) => {
  if (!event.isComposing && event.key === 'Escape') {
    event.preventDefault();
    q('#sd-mkdir-cancel').click();
  }
};
q('#sd-mkdir-form').onsubmit = (event) => {
  event.preventDefault();
  action(async () => {
    if (diskOperationBusy()) {
      status('Wait for the current disk operation to finish.');
      return;
    }
    const name = q('#sd-mkdir-name').value.trim();
    if (!name) throw Error('Enter a folder name or relative path.');
    const form = q('#sd-mkdir-form'), button = form.querySelector('button[type="submit"]');
    const idleLabel = button.textContent;
    creatingFolder = true;
    button.textContent = 'Creating…';
    updateActions();
    status('Creating folder…');
    try {
      await D.mkdir((folder ? folder + '/' : '') + name);
      q('#sd-mkdir-form').hidden = true;
      q('#sd-mkdir').hidden = false;
      diskRefreshQueued = false;
      try {
        await refresh();
      } catch (error) {
        status('Folder created, but the folder list could not be refreshed: ' + errorMessage(error), true);
        q('#sd-mkdir').focus({ preventScroll: true });
        return;
      }
      status('Folder created.');
      q('#sd-mkdir').focus();
    } finally {
      creatingFolder = false;
      button.textContent = idleLabel;
      finishDiskOperation();
    }
  });
};
function computerDownload(blob, name) {
  const url = URL.createObjectURL(blob);
  const anchor = el('a', { href: url, download: name });
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
async function writeFile(path, blob, owner) {
  const existing = await D.get(path);
  if (existing?.kind === 'folder') throw Error('A folder already has that name.');
  if (existing && !confirm('Replace “' + path + '” on the virtual disk?')) return false;
  await D.write(path, blob, {
    overwrite: !!existing,
    revision: existing?.revision,
    app: owner,
  });
  return true;
}
async function writeUploadBatch(files, resolvePath) {
  const seen = new Set();
  const plan = [];
  for (const file of files) {
    const path = resolvePath(file);
    if (seen.has(path)) {
      throw Error(
        `More than one selected file maps to “${path}”. Upload the files as a folder to preserve their paths.`,
      );
    }
    seen.add(path);

    const existing = await D.get(path);
    if (existing?.kind === 'folder') throw Error(`A folder already uses the path “${path}”.`);
    plan.push({ file, path, existing });
  }

  const replacements = plan.filter((item) => item.existing);
  if (replacements.length) {
    const examples = replacements.slice(0, 5).map((item) => item.path);
    const remaining = replacements.length > examples.length
      ? `\n…and ${replacements.length - examples.length} more`
      : '';
    const prompt =
      `Replace ${replacements.length} existing file${replacements.length === 1 ? '' : 's'}?\n\n` +
      examples.join('\n') +
      remaining +
      '\n\nOther selected files will be added.';
    if (!confirm(prompt)) return null;
  }

  let uploaded = 0;
  const progressInterval = Math.max(1, Math.ceil(plan.length / 10));
  try {
    for (const item of plan) {
      await D.write(item.path, item.file, {
        overwrite: !!item.existing,
        revision: item.existing?.revision,
        app: '',
      });
      uploaded++;
      if (uploaded % progressInterval === 0 || uploaded === plan.length) {
        status(`Uploaded ${uploaded} of ${plan.length} files…`);
      }
    }
  } catch (error) {
    throw Error(
      `Uploaded ${uploaded} of ${plan.length} files before the failure. ${errorMessage(error)} Check the virtual disk before trying again.`,
    );
  }
  return uploaded;
}
async function refreshAfterUpload(uploaded) {
  diskRefreshQueued = false;
  try {
    await refresh();
    return true;
  } catch (error) {
    status(
      `Uploaded ${countLabel(uploaded, 'file')}, but the folder could not be refreshed: ${errorMessage(error)}`,
      true,
    );
    return false;
  }
}
q('#sd-save-form').onsubmit = (event) => {
  event.preventDefault();
  action(async () => {
    if (diskOperationBusy()) {
      status('Wait for the current disk operation to finish.');
      return;
    }
    if (!pending) throw Error('No export is waiting.');

    const saveButton = q('#sd-save-form button');
    const idleLabel = saveButton.textContent;
    const path = (folder ? folder + '/' : '') + q('#sd-filename').value;
    saving = true;
    saveButton.textContent = 'Saving…';
    updateActions();
    try {
      const saved = await writeFile(path, pending.blob, app?.id);
      if (!saved) {
        status('Save canceled. No file was written.');
        return;
      }

      pending = null;
      q('#sd-save-form').hidden = true;
      mode = 'browse';
      importControls();
      diskRefreshQueued = false;
      try {
        await refresh();
      } catch (error) {
        status('Saved ' + path + ', but the folder could not be refreshed: ' + errorMessage(error), true);
        return;
      }
      status('Saved ' + path + ' to the shared virtual disk.');
    } finally {
      saving = false;
      saveButton.textContent = idleLabel;
      finishDiskOperation();
    }
  });
};
async function uploadSelection(input, preserveStructure) {
  const files = [...input.files];
  const targetFolder = folder;
  const uploadButton = q(preserveStructure ? '#sd-upload-folder' : '#sd-upload');
  if (diskOperationBusy()) {
    status('Wait for the current disk operation to finish.');
    input.value = '';
    return;
  }
  if (!files.length) {
    status('No files selected.');
    input.value = '';
    uploadButton.focus();
    return;
  }

  uploading = true;
  updateActions();
  status(`Checking ${countLabel(files.length, 'selected file path')}…`);
  try {
    const count = await writeUploadBatch(files, (file) => {
      const relativePath = preserveStructure ? file.webkitRelativePath : file.name;
      return (targetFolder ? targetFolder + '/' : '') + relativePath;
    });
    if (count === null) {
      status('Upload canceled. No files were written.');
      return;
    }
    if (await refreshAfterUpload(count)) {
      status(
        preserveStructure
          ? 'Uploaded ' + countLabel(count, 'file') + ' with their folder structure.'
          : 'Uploaded ' + countLabel(count, 'file') + '.',
      );
    }
  } finally {
    input.value = '';
    uploading = false;
    finishDiskOperation();
    uploadButton.focus();
  }
}
q('#sd-upload-folder').onclick=()=>q('#sd-upload-directory').click();
q('#sd-upload-directory').addEventListener('cancel', () => {
  status('Folder upload canceled. No files were written.');
  q('#sd-upload-folder').focus({ preventScroll: true });
});
q('#sd-upload-directory').onchange=()=>action(()=>uploadSelection(q('#sd-upload-directory'),true));
q('#sd-upload').onclick=()=>q('#sd-upload-files').click();
q('#sd-upload-files').addEventListener('cancel', () => {
  status('File upload canceled. No files were written.');
  q('#sd-upload').focus({ preventScroll: true });
});
q('#sd-upload-files').onchange=()=>action(()=>uploadSelection(q('#sd-upload-files'),false));
async function zipLibrary() {
  return loadSuiteScript('JSZip', new URL('rabbithole/shared-suite/vendor/jszip.min.js', base).href, 'ZIP library');
}

async function archiveLibrary() {
  return loadSuiteScript('SuiteDiskZip', new URL('rabbithole/shared-suite/disk-zip.js?v=disk-zip-readable-20261212', base).href, 'disk ZIP support');
}

let diskRestore = null;
async function archiveAction(fn) {
  if (diskOperationBusy()) {
    status('Wait for the current disk operation to finish.');
    return;
  }
  archiveWorking = true;
  updateActions();
  try {
    await fn();
  } catch (error) {
    status(errorMessage(error), true);
  } finally {
    archiveWorking = false;
    finishDiskOperation();
  }
}

function discardRestore() {
  diskRestore = null;
  q('#sd-backup-preview').hidden = true;
}
q('#sd-backup-cancel').onclick = () => {
  discardRestore();
  q('#sd-backup-import').focus({ preventScroll: true });
};
async function prepareRestore(file) {
  discardRestore();
  const before = await D.all();
  const snapshot = D.fingerprint(before);
  const Archive = await archiveLibrary();
  if (file.size > Archive.MAX) throw Error('Disk ZIP exceeds 200 MiB.');

  status('Reading disk ZIP…');
  const entries = await Archive.unpack(await zipLibrary(), await file.arrayBuffer());
  if (D.fingerprint(await D.all()) !== snapshot) {
    throw Error('Virtual disk changed during ZIP reading. Import again.');
  }

  const files = entries.filter((entry) => entry.kind === 'file');
  const existing = new Map(before.map((entry) => [entry.path, entry]));
  const conflicts = entries.filter((entry) => existing.has(entry.path));
  const folderCount = entries.filter((entry) => entry.kind === 'folder').length;
  const currentFileCount = before.filter((entry) => entry.kind === 'file').length;
  diskRestore = { entries, snapshot };
  $('#sd-backup-policy').value = 'keep';
  $('#sd-backup-summary').textContent =
    countLabel(files.length, 'file') +
    ', ' +
    countLabel(folderCount, 'folder') +
    ', ' +
    (files.reduce((total, entry) => total + entry.blob.size, 0) / 1024).toFixed(1) +
    ' KiB. ' +
    countLabel(conflicts.length, 'existing path') +
    ' match. Current disk: ' +
    countLabel(currentFileCount, 'file') + '.';
  $('#sd-backup-preview').hidden = false;
  status('ZIP validated. Choose a restore policy, then apply. The disk is unchanged.');
  $('#sd-backup-policy').focus();
}
q('#sd-backup-export').onclick = () => archiveAction(async () => {
  status('Preparing whole-disk ZIP…');
  const entries = await D.all();
  const Archive = await archiveLibrary();
  const bytes = await Archive.pack(await zipLibrary(), entries);
  computerDownload(
    new Blob([bytes], { type: 'application/zip' }),
    'tlal-virtual-disk.zip',
  );
  status('Exported the entire virtual disk to ZIP.');
});
q('#sd-backup-import').onclick = () => q('#sd-backup-file').click();
q('#sd-backup-file').addEventListener('cancel', () => {
  status('ZIP import canceled. The virtual disk is unchanged.');
  q('#sd-backup-import').focus({ preventScroll: true });
});
q('#sd-backup-file').onchange = () => archiveAction(async () => {
  try {
    const file = q('#sd-backup-file').files[0];
    if (file) await prepareRestore(file);
    else {
      status('ZIP import canceled. The virtual disk is unchanged.');
      q('#sd-backup-import').focus({ preventScroll: true });
    }
  } finally {
    q('#sd-backup-file').value = '';
  }
});
q('#sd-backup-selected').onclick = () => archiveAction(async () => {
  if (selected.size !== 1) throw Error('Select one ZIP file on the disk.');
  const entry = await D.get([...selected][0]);
  if (entry?.kind !== 'file' || !entry.path.toLowerCase().endsWith('.zip')) {
    throw Error('Select a ZIP file.');
  }
  await prepareRestore(entry.blob);
});
q('#sd-backup-apply').onclick=()=>archiveAction(async()=>{
 if(!diskRestore)throw Error('Import a ZIP to preview first.');
 const policy=q('#sd-backup-policy').value;
 if(policy==='replace'&&!confirm('Replace the entire virtual disk with this ZIP? Files not in the backup will be deleted.')){
  status('Restore canceled. The Virtual disk is unchanged.');
  return;
 }
 const result=await D.importEntries(diskRestore.entries,{policy,expectedSnapshot:diskRestore.snapshot});
 discardRestore();
 folder='';
 selected.clear();
 diskRefreshQueued=false;
 try{await refresh();}
 catch(error){status('Disk restored, but its contents could not be refreshed: '+errorMessage(error),true);return;}
 status(
  'Disk restored: ' + countLabel(result.filesWritten, 'file') + ' written, ' +
  countLabel(result.filesSkipped, 'file') + ' kept, ' +
  countLabel(result.foldersAdded, 'folder') + ' added.',
 );
}).then(()=>{
 if(!diskRestore)q('#sd-backup-import').focus({preventScroll:true});
});
async function downloadSelected() {
  if (diskOperationBusy()) {
    status('Wait for the current disk operation to finish.');
    return;
  }
  downloading = true;
  const paths = [...selected];
  const button = q('#sd-download');
  button.textContent = 'Preparing download…';
  updateActions();
  status('Reading selected files and folders…');
  try {
    const entries = await D.readSelection(paths);
    if (entries.length === 1 && entries[0].kind === 'file') {
      computerDownload(entries[0].blob, entries[0].path.split('/').pop());
    } else {
      const Zip = await zipLibrary();
      const zip = new Zip();
      for (const entry of entries) {
        if (entry.kind === 'folder') zip.folder(entry.path);
        else zip.file(entry.path, entry.blob);
      }
      const archive = await zip.generateAsync(
        { type: 'blob' },
        (progress) => status('Preparing download · ' + Math.floor(progress.percent) + '%'),
      );
      computerDownload(archive, 'virtual-disk.zip');
    }
    status('Downloaded selected files and folders.');
  } finally {
    downloading = false;
    button.textContent = 'Download selected';
    finishDiskOperation();
  }
}
q('#sd-download').onclick = () => action(downloadSelected);
async function deleteSelected() {
  if (diskOperationBusy()) {
    status('Wait for the current disk operation to finish.');
    return;
  }
  if (!selected.size) return;

  const paths = [...selected];
  if (!confirm(
    'Delete ' + countLabel(paths.length, 'selected item') +
    ', including any files inside selected folders?',
  )) {
    status('Deletion canceled. Virtual disk contents are unchanged.');
    return;
  }

  deleting = true;
  const button = q('#sd-delete');
  button.textContent = 'Deleting…';
  updateActions();
  status('Deleting selected files and folders…');
  try {
    const result = await D.removeMany(paths);
    for (const path of paths) selected.delete(path);
    diskRefreshQueued = false;
    try {
      await refresh();
    } catch (error) {
      status(
        countLabel(result.removed, 'disk item') +
        ' deleted, but the folder could not be refreshed: ' + errorMessage(error),
        true,
      );
      return;
    }
    status(countLabel(result.removed, 'disk item') + ' deleted.');
  } finally {
    deleting = false;
    button.textContent = 'Delete selected';
    finishDiskOperation();
  }
}
q('#sd-delete').onclick = () => action(deleteSelected);

async function importFiles(entries, relative = false) {
  const input = chosenInput();
  if (!input) throw Error('Choose an import target.');
  if (!entries.length) throw Error('Choose at least one file.');
  if (!input.multiple && entries.length !== 1) {
    throw Error('This importer accepts one file at a time.');
  }

  const unsupported = entries.filter((entry) => !supported(entry, input));
  if (unsupported.length) {
    const examples = unsupported.slice(0, 3).map((entry) => entry.path).join(', ');
    const remaining = unsupported.length > 3 ? ' and ' + (unsupported.length - 3) + ' more' : '';
    const count = unsupported.length === 1 ? '1 file is' : unsupported.length + ' files are';
    throw Error(
      count +
        ' not supported by this importer: ' +
        examples +
        remaining +
        '. Choose compatible files or a different importer.',
    );
  }

  const transfer = new DataTransfer();
  for (const entry of entries) {
    const prefix = folder ? folder + '/' : '';
    const relativePath = relative
      ? (folder.split('/').pop() || 'disk') + '/' + entry.path.slice(prefix.length)
      : '';
    transfer.items.add(D.asFile(entry, relativePath));
  }
  input.files = transfer.files;
  dialog.close();
  pending = null;
  try {
    if (input.onchange) await input.onchange({ target: input });
    else input.dispatchEvent(new Event('change', { bubbles: true }));
  } catch (error) {
    if (!dialog.open) dialog.showModal();
    throw Error(
      'The files reached the importer, but it could not finish: ' +
        (error?.message || String(error)) +
        '. Reopen the importer and try again.',
    );
  }
}
async function runDiskImport(operation, message) {
  if (diskOperationBusy()) {
    status('Wait for the current disk operation to finish.');
    return;
  }
  importing = true;
  updateActions();
  status(message);
  try {
    await operation();
  } finally {
    importing = false;
    finishDiskOperation();
  }
}
q('#sd-import').onclick = () => action(() => runDiskImport(async () => {
  const entries = [];
  for (const path of selected) {
    const entry = await D.get(path);
    if (entry?.kind !== 'file') {
      throw Error('Open a folder to select its files, or use a folder importer.');
    }
    entries.push(entry);
  }
  await importFiles(entries);
}, 'Preparing selected files…'));
q('#sd-import-folder').onclick = () => action(() => runDiskImport(async () => {
  const prefix = folder ? folder + '/' : '';
  const entries = (await D.all()).filter(
    (entry) => entry.kind === 'file' && entry.path.startsWith(prefix),
  );
  await importFiles(entries, true);
}, 'Preparing folder import…'));
window.addEventListener('suite-disk-change',()=>{
 if(!dialog.open)return;
 rememberDiskRefreshFocus();
 if(diskOperationBusy()){diskRefreshQueued=true;return;}
 action(refresh);
});
const source = el('dialog', {
  id: 'suite-load-source',
  'aria-labelledby': 'suite-load-title',
});
source.innerHTML =
  '<h2 id="suite-load-title">Load content</h2>' +
  '<p>Choose where to load your files from.</p>' +
  '<div class="sd-source-actions">' +
  '<button type="button" id="suite-load-local">Local disk</button>' +
  '<button type="button" id="suite-load-virtual">Virtual disk</button>' +
  '<button type="button" id="suite-load-cancel">Cancel</button>' +
  '</div>';
document.body.append(source);
let sourceInput = null;
let sourceDialogOrigin = null;
source.addEventListener('keydown', (event) => event.stopPropagation());
source.addEventListener('close', () => {
  if (document.querySelector('dialog[open]')) return;
  const origin = sourceDialogOrigin;
  sourceDialogOrigin = null;
  if (origin?.isConnected && origin.getClientRects().length) {
    origin.focus({ preventScroll: true });
  }
});
source.querySelector('#suite-load-cancel').onclick = () => {
  source.close();
  sourceInput = null;
};
source.addEventListener('cancel', () => {
  sourceInput = null;
});
source.querySelector('#suite-load-local').onclick = () => {
  const input = sourceInput;
  source.close();
  sourceInput = null;
  if (!input?.isConnected) return;
  localInput = input;
  try {
    input.click();
  } finally {
    localInput = null;
  }
};
source.querySelector('#suite-load-virtual').onclick = () => {
  const input = sourceInput;
  source.close();
  sourceInput = null;
  if (input?.isConnected) show('browse', null, input);
};
document.addEventListener('click', (event) => {
  const input = event.target;
  if (
    !(input instanceof HTMLInputElement) ||
    input.type !== 'file' ||
    input.disabled ||
    dialog.contains(input) ||
    input === localInput
  ) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  sourceInput = input;
  sourceDialogOrigin = document.activeElement;
  if (!source.open) source.showModal();
}, true);
// Suite-wide task dashboard uses existing app notebooks and never runs their tasks.
const tasksButton = el(
  'button',
  { type: 'button', id: 'suite-tasks-open', title: 'Tasks across all apps (Alt+Shift+T)' },
  'Tasks',
);
bar.append(tasksButton);
document.querySelector('.desktop-header-links')?.append(tasksButton);
let tasksLoading;
async function tasks() {
  if (!window.SuiteTaskBoard) {
    if (!tasksLoading) {
      tasksLoading = (async () => {
        for (const [name, globalName] of [
          ['notebook-core.js', 'SuiteNotebookCore'],
          ['task-board-core.js', 'SuiteTaskBoardCore'],
          ['task-board.js', 'SuiteTaskBoard'],
        ]) {
          const source = new URL(
            'rabbithole/shared-suite/' +
              name +
              '?v=task-board-live-region-order-20261213',
            base,
          ).href;
          const isReady =
            globalName === 'SuiteTaskBoard'
              ? (library) => typeof library.open === 'function'
              : undefined;
          await loadSuiteScript(globalName, source, 'task dashboard', isReady);
        }
      })().catch((error) => {
        tasksLoading = null;
        throw error;
      });
    }
    await tasksLoading;
  }
  await SuiteTaskBoard.open();
}
tasksButton.onclick = () => runLoaderAction(tasksButton, {
  label: 'Tasks',
  title: 'Tasks across all apps (Alt+Shift+T)',
  loading: 'Loading tasks…',
  retry: 'Retry tasks',
  open: tasks,
});
document.addEventListener('keydown', (event) => {
  if (
    event.defaultPrevented || event.repeat || event.isComposing || isEditingTarget(event.target) ||
    !event.altKey || !event.shiftKey || event.ctrlKey || event.metaKey ||
    event.code !== 'KeyT' || document.querySelector('dialog[open]')
  ) {
    return;
  }
  event.preventDefault();
  event.stopImmediatePropagation();
  tasksButton.click();
}, true);
async function runLoaderAction(
  button,
  { label, title, loading, retry, open: openAction },
) {
  const restoreFocus = document.activeElement === button;
  button.disabled = true;
  button.setAttribute('aria-busy', 'true');
  button.textContent = loading;
  setHubStatus(loading);
  hubStatus.hidden = false;
  try {
    await openAction();
    button.textContent = label;
    button.title = title;
    setHubStatus('');
    hubStatus.hidden = true;
  } catch (error) {
    button.textContent = retry;
    button.title =
      errorMessage(error) || label + ' could not load. Retry to try again.';
    setHubStatus(button.title, true);
    hubStatus.hidden = false;
  } finally {
    button.disabled = false;
    button.removeAttribute('aria-busy');
    if (
      restoreFocus &&
      button.isConnected &&
      !document.querySelector('dialog[open]')
    ) {
      button.focus({ preventScroll: true });
    }
  }
}
if (app || desktopNavigation) {
  const contentHubTitle = 'Publish and reuse content across apps';
  const contentHubButton = el(
    'button',
    { type: 'button', id: 'suite-content-hub-open', title: contentHubTitle },
    'Content hub',
  );
  (app ? bar : desktopNavigation).append(contentHubButton);
  let contentHubLoading;
  async function openContentHub() {
    if (!contentHubLoading) {
      contentHubLoading = (async () => {
        for (const [path, globalName] of [
          ['content-hub-core.js', 'SuiteContentHubCore'],
          ['templates.js', 'SuiteTemplates'],
          ['content-hub-visual.js', 'SuiteContentHubVisual'],
          ['content-hub-ui.js', 'SuiteContentHub'],
        ]) {
          const source = new URL(
            'rabbithole/shared-suite/' +
              path +
              '?v=content-hub-live-region-order-20261213',
            base,
          ).href;
          const isReady =
            globalName === 'SuiteContentHub'
              ? (library) => typeof library.open === 'function'
              : undefined;
          await loadSuiteScript(globalName, source, 'content hub', isReady);
        }
      })().catch((error) => {
        contentHubLoading = null;
        throw error;
      });
    }
    const library = await contentHubLoading;
    await library.open();
  }
  contentHubButton.onclick = () => runLoaderAction(contentHubButton, {
    label: 'Content hub',
    title: contentHubTitle,
    loading: 'Loading content hub…',
    retry: 'Retry content hub',
    open: openContentHub,
  });
}
if (app) {
  const skillsTitle = 'Manage skills for this app';
  const skillsButton = el(
    'button',
    { type: 'button', id: 'suite-skills-open', title: skillsTitle },
    'Skill set',
  );
  bar.append(skillsButton);
  let skillsLoading;
  async function loadSkills() {
    if (!skillsLoading) {
      const source = new URL(
        'rabbithole/shared-suite/skills-ui.js?v=skills-live-region-order-20261213',
        base,
      ).href;
      skillsLoading = loadSuiteScript(
        'SuiteSharedSkills', source, 'skill catalog',
        (library) => typeof library.open === 'function',
      ).catch((error) => {
        skillsLoading = null;
        throw error;
      });
    }
    const library = await skillsLoading;
    await library.open();
  }
  skillsButton.onclick = () => runLoaderAction(skillsButton, {
    label: 'Skill set',
    title: skillsTitle,
    loading: 'Loading skills…',
    retry: 'Retry skills',
    open: loadSkills,
  });

  const reviewTitle = 'Review current work';
  const reviewButton = el(
    'button',
    { type: 'button', id: 'suite-review-open', title: reviewTitle },
    'Review',
  );
  bar.append(reviewButton);
  let reviewLoading;
  async function loadReview() {
    if (!reviewLoading) {
      reviewLoading = (async () => {
        const scripts = [
          ['notebook-core.js', 'SuiteNotebookCore'],
          ['quality.js', 'SuiteQuality'],
          ['quality-baseline.js', 'SuiteQualityBaseline'],
          ['review-core.js', 'SuiteReviewCore'],
          ['review.js', 'SuiteReview'],
        ];
        for (const [name, globalName] of scripts) {
          const source = new URL(
            'rabbithole/shared-suite/' +
              name +
                '?v=review-quality-live-region-order-20261213',
            base,
          ).href;
          const isReady =
            globalName === 'SuiteReview'
              ? (library) => typeof library.open === 'function'
              : undefined;
          await loadSuiteScript(globalName, source, 'work review', isReady);
        }
      })().catch((error) => {
        reviewLoading = null;
        throw error;
      });
    }
    await reviewLoading;
    await SuiteReview.open();
  }
  reviewButton.onclick = () => runLoaderAction(reviewButton, {
    label: 'Review',
    title: reviewTitle,
    loading: 'Loading review…',
    retry: 'Retry review',
    open: loadReview,
  });

  const toolActionsTitle = suiteText('Native editing actions and portable inventory');
  const toolActionsButton = el(
    'button',
    { type: 'button', id: 'suite-tool-actions-open', title: toolActionsTitle },
    suiteText('Tool actions'),
  );
  bar.append(toolActionsButton);
  let toolActionsLoading;
  async function loadToolActions() {
    if (!toolActionsLoading) {
      toolActionsLoading = (async () => {
        const scripts = [
          ['capabilities.js', 'SuiteCapabilities'],
          ['capabilities-ui.js', 'SuiteToolActions'],
          ['action-presets.js', 'SuiteActionPresets'],
          ['editing-workflows.js', 'SuiteEditingWorkflows'],
        ];
        const readiness = {
          SuiteCapabilities: (library) =>
            typeof library.actions === 'function' &&
            typeof library.apply === 'function',
          SuiteToolActions: (library) => typeof library.open === 'function',
          SuiteActionPresets: (library) =>
            typeof library.current === 'function' &&
            document.getElementById('sp-presets'),
          SuiteEditingWorkflows: (library) =>
            typeof library.validate === 'function' &&
            document.getElementById('ew-library'),
        };
        for (const [name, globalName] of scripts) {
          const source = new URL(
            'rabbithole/shared-suite/' +
              name +
              '?v=tool-actions-live-region-order-20261213',
            base,
          ).href;
          await loadSuiteScript(
            globalName,
            source,
            'tool actions',
            readiness[globalName],
          );
        }
      })().catch((error) => {
        toolActionsLoading = null;
        throw error;
      });
    }
    await toolActionsLoading;
    await SuiteToolActions.open();
  }
  toolActionsButton.onclick = () => runLoaderAction(toolActionsButton, {
    label: suiteText('Tool actions'),
    title: toolActionsTitle,
    loading: suiteText('Loading tool actions…'),
    retry: suiteText('Retry tool actions'),
    open: loadToolActions,
  });

  if (!['shelliX', 'codeiX', 'muxiX'].includes(app.id)) {
    const projectZipTitle = suiteText('Import or export a complete native project');
    const projectZipButton = el(
      'button',
      { type: 'button', id: 'suite-project-zip-open', title: projectZipTitle },
      suiteText('Project ZIP'),
    );
    bar.append(projectZipButton);
    let projectZipLoading;
    async function loadProjectZip() {
      if (!projectZipLoading) {
        projectZipLoading = (async () => {
          const scripts = [
            ['project-zip.js', 'SuiteProjectZip'],
            ['project-zip-ui.js', 'SuiteProjectZipUI'],
          ];
          for (const [name, globalName] of scripts) {
            const source = new URL(
              'rabbithole/shared-suite/' +
                name +
                '?v=project-zip-live-region-order-20261213',
              base,
            ).href;
            const isReady = globalName === 'SuiteProjectZipUI'
              ? (library) => typeof library.open === 'function'
              : undefined;
            await loadSuiteScript(globalName, source, 'project ZIP', isReady);
          }
        })().catch((error) => {
          projectZipLoading = null;
          throw error;
        });
      }
      await projectZipLoading;
      await SuiteProjectZipUI.open();
    }
    projectZipButton.onclick = () => runLoaderAction(projectZipButton, {
      label: suiteText('Project ZIP'),
      title: projectZipTitle,
      loading: suiteText('Loading project ZIP…'),
      retry: suiteText('Retry project ZIP'),
      open: loadProjectZip,
    });
  }
}
if (app) {
  const catalogueTitle = 'Native templates and layout themes';
  const catalogueButton = el(
    'button',
    { type: 'button', id: 'suite-catalogue-open', title: catalogueTitle },
    'App catalogue',
  );
  bar.append(catalogueButton);
  let catalogueLoading;
  async function loadCatalogue() {
    if (!catalogueLoading) {
      catalogueLoading = (async () => {
        const scripts = [
          ['templates.js', 'SuiteTemplates'],
          ['catalogue/core.js', 'SuiteNativeCatalogue'],
          ['catalogue/preferences.js', 'SuiteCataloguePreferences'],
          ['catalogue/ui.js', 'SuiteCatalogue'],
        ];
        for (const [path, globalName] of scripts) {
          const source = new URL('rabbithole/shared-suite/' + path + '?v=catalogue-live-region-order-20261213', base).href;
          const isReady = globalName === 'SuiteCatalogue' ? (library) => typeof library.open === 'function' : undefined;
          await loadSuiteScript(globalName, source, 'app catalogue', isReady);
        }
      })().catch((error) => {
        catalogueLoading = null;
        throw error;
      });
    }
    await catalogueLoading;
    await SuiteCatalogue.open();
  }
  catalogueButton.onclick = () => runLoaderAction(catalogueButton, {
    label: 'App catalogue',
    title: catalogueTitle,
    loading: 'Loading catalogue…',
    retry: 'Retry catalogue',
    open: loadCatalogue,
  });
}
// Shared navigation and display controls load independently of document editors.
const hubStatus = el('span', {
  id: 'suite-navigation-status',
  role: 'status',
  'aria-live': 'polite',
});
hubStatus.hidden = true;
function setHubStatus(message, isError = false) {
  hubStatus.setAttribute('role', isError ? 'alert' : 'status');
  hubStatus.setAttribute('aria-live', isError ? 'assertive' : 'polite');
  hubStatus.style.color = isError ? 'var(--tlal-maroon, #8b1e3f)' : '';
  hubStatus.textContent = message;
}
(desktopNavigation || bar).append(hubStatus);
window.SuiteHubReady = (async () => {
  for (const [name, globalName] of [
    ['hub-core.js', 'SuiteHubCore'],
    ['hub.js', 'SuiteHub'],
  ]) {
    const source = new URL(
      'rabbithole/shared-suite/' + name + '?v=hub-single-result-copy-20261213',
      base,
    ).href;
    const isReady = globalName === 'SuiteHub' ? (library) => typeof library.open === 'function' : undefined;
    await loadSuiteScript(globalName, source, 'suite navigation', isReady);
  }
  return window.SuiteHub;
})();
window.SuiteHubReady.catch((error) => {
  console.warn(errorMessage(error));
  setHubStatus('Suite navigation could not load. Refresh the page to retry.', true);
  hubStatus.hidden = false;
});
window.SuiteDiskUI = {
  uploadLimitError,
  loadZipLibrary: zipLibrary,
  googleAccount,
  googleDrive,
  open: show,
  getDestination: () => destination,
  setDestination(value) {
    if (!['computer', 'disk'].includes(value)) {
      throw Error('Choose Computer or Virtual disk.');
    }
    destination = value;
    target.value = value;
    try {
      localStorage.setItem(
        'suite-export-destination-' + (app?.id || 'desktop'),
        value,
      );
    } catch {}
  },
  async download(anchor) {
    if (destination !== 'disk') {
      anchor.click();
      return true;
    }
    try {
      const response = await fetch(anchor.href);
      if (!response.ok) throw Error('Could not read the exported file.');
      const blob = await response.blob();
      await show('save', { blob, name: anchor.download || 'export' });
      return true;
    } catch (error) {
      await show();
      status('Export was not saved: ' + errorMessage(error), true);
      return false;
    }
  },
  computerDownload,
};
// Discoverable keyboard help shared by every suite app.
const shortcutButton = el(
  'button',
  {
    type: 'button',
    id: 'suite-shortcuts-open',
    'aria-label': 'Keyboard shortcuts',
    title: 'Keyboard shortcuts · Alt+Shift+H',
  },
  '?',
);
const shortcutDialog = el('dialog', {
  id: 'suite-shortcuts',
  'aria-labelledby': 'suite-shortcuts-title',
});
shortcutDialog.innerHTML = `
  <div class="sd-heading">
    <h2 id="suite-shortcuts-title">Keyboard shortcuts</h2>
    <button type="button" aria-label="Close keyboard shortcuts">×</button>
  </div>
  <dl>
    <dt>Alt + Shift + H</dt><dd>Open this help</dd>
    <dt>Alt + Shift + D</dt><dd>Open the virtual disk</dd>
    <dt>Alt + Shift + T</dt><dd>Open tasks across all apps</dd>
    <dt>Alt + Shift + P</dt><dd id="suite-shortcut-app-actions"></dd>
    <dt>Tab / Shift + Tab</dt><dd>Move between controls; the first link skips to the workspace</dd>
    <dt>Escape</dt><dd>Close the current dialog</dd>
  </dl>
  <div id="suite-shortcuts-context"></div>
  <p>Document-specific editing shortcuts remain available in each app.
    Global shortcuts are inactive while editing a field.</p>
`;
shortcutDialog.querySelector('#suite-shortcut-app-actions').textContent =
  suiteText('Open apps and workspace actions');
bar.append(shortcutButton);
document.body.append(shortcutDialog);
let shortcutOrigin;
function openShortcuts() {
  if (document.querySelector('dialog[open]')) return;
  shortcutOrigin = document.activeElement;
  const context = shortcutDialog.querySelector('#suite-shortcuts-context');
  context.replaceChildren();
  if (document.getElementById('suite-workspace-open')) {
    context.append(el('p', {}, 'Ctrl / ⌘ + K · Open workspace commands when focus is outside a text field'));
  }
  if (document.getElementById('sai-prompt')) {
    context.append(
      el(
        'p',
        {},
        'In the chat message: Ctrl / ⌘ + Enter sends; Enter adds a line. Escape hides chat without stopping a request.',
      ),
    );
  }
  shortcutDialog.showModal();
}
shortcutButton.onclick = openShortcuts;
shortcutDialog.querySelector('button').onclick = () => shortcutDialog.close();
shortcutDialog.addEventListener('close', () => {
  const origin = shortcutOrigin;
  shortcutOrigin = null;
  const topDialog = [...document.querySelectorAll('dialog[open]')].at(-1);
  const usable = (target) =>
    target?.isConnected &&
    target !== document.body &&
    target !== document.documentElement &&
    !target.matches(':disabled') &&
    target.getClientRects().length &&
    !target.closest('[inert]') &&
    (!topDialog || topDialog.contains(target));
  const target = usable(origin) ? origin : usable(shortcutButton) ? shortcutButton : null;
  target?.focus({ preventScroll: true });
});
shortcutDialog.addEventListener('keydown', (event) => event.stopPropagation());
document.addEventListener('keydown', (event) => {
  if (
    event.defaultPrevented ||
    event.repeat ||
    event.isComposing ||
    isEditingTarget(event.target) ||
    !event.altKey ||
    !event.shiftKey ||
    event.ctrlKey ||
    event.metaKey ||
    document.querySelector('dialog[open]')
  ) {
    return;
  }
  if (event.code !== 'KeyH' && event.code !== 'KeyD') return;

  event.preventDefault();
  event.stopImmediatePropagation();
  if (event.code === 'KeyH') openShortcuts();
  else open.click();
}, true);

if (app || desktopNavigation) {
  const loadLocalization = () => {
    if (typeof window.TLALI18N?.t === 'function') return;
    const localizationSource = new URL(
      'rabbithole/shared-suite/localization.js?v=hub-single-result-copy-20261213',
      base,
    ).href;
    loadSuiteScript(
      'TLALI18N',
      localizationSource,
      'language options',
      (library) => typeof library.t === 'function',
    ).catch((error) => {
      console.warn(errorMessage(error));
      setHubStatus('Language options could not load. Refresh the page to retry.');
      hubStatus.hidden = false;
    });
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', loadLocalization, { once: true });
  } else {
    loadLocalization();
  }
}

})();
