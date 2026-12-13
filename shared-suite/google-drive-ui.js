(function () {
"use strict";

const css = document.createElement("link");
css.rel = "stylesheet";
css.href = new URL(
  "google-drive.css?v=drive-touch-input-zoom-20261213",
  document.currentScript.src,
).href;
document.head.append(css);

const siteConfigURL = new URL("google-drive-config.json", document.currentScript.src);
const Drive = window.SuiteGoogleDrive;
const KEY = "suite-google-drive-config-v1";
const SCOPES = Drive.SCOPES;
let config = {},
  grantedAccess = "files",
  token = "",
  expires = 0,
  expiryTimer = null,
  authPromise,
  pickerPromise,
  client,
  mode = "browse",
  input = null,
  pending = null,
  resolveSave = null,
  resolveConnect = null,
  folder = { id: "root", name: "My Drive" },
  trail = [],
  selected = new Map(),
  files = [],
  nextPage = "",
  busy = false,
  authenticating = false,
  controller = null,
  generation = 0,
  filterTimer = 0,
  filterAnnouncementTimer = 0,
  configStorageUnavailable = false;
try {
  const saved = JSON.parse(localStorage.getItem(KEY) || '{}');
  if (saved && typeof saved === 'object' && !Array.isArray(saved)) {
    for (const key of ['clientId', 'apiKey', 'appId', 'access'])
      if (typeof saved[key] === 'string') config[key] = saved[key];
  }
} catch {
  configStorageUnavailable = true;
}
const d = document.createElement('dialog');
d.id = 'suite-google-drive';
d.className = 'sd-dialog';
d.setAttribute('aria-labelledby', 'gd-title');
d.innerHTML = `
  <div class="sd-heading">
    <div>
      <div class="sd-eyebrow">CLOUD STORAGE</div>
      <h2 id="gd-title">Google Drive</h2>
    </div>
    <button type="button" id="gd-close" aria-label="Close Google Drive">×</button>
  </div>
  <p>Connect through Google’s sign-in and confirmation window. No API key or client secret is needed. Browse files here, then load or save with the usual controls.</p>
  <details id="gd-settings">
    <summary>Google connection setup · no API key</summary>
    <p>
      One-time setup: enable Google Drive API (plus Google Docs API for colabriX shared boards) and create a Web application OAuth client in Google Cloud. Authorize this JavaScript origin: <code id="gd-origin"></code>. Google requires this public client ID to identify the app; a confirmation popup cannot replace it.
    </p>
    <label>
      OAuth client ID
      <input id="gd-client-id" autocomplete="off" placeholder="…apps.googleusercontent.com">
    </label>
    <label>
      Access to confirm with Google
      <select id="gd-access">
        <option value="files">Files created by or shared with this suite</option>
        <option value="all">All Drive files · read and write</option>
      </select>
    </label>
    <p>
      To browse existing files and folders without Google Picker or an API key, choose All Drive files, then approve that access in Google’s confirmation window. Google’s full Drive scope also permits deletion, although this suite has no remote-delete action. Google or your organization may require app verification or administrator approval for this broader scope.
    </p>
    <button type="button" id="gd-save-config">Save connection settings</button>
    <details id="gd-picker-settings">
      <summary>Optional: Google Picker</summary>
      <p>
        Google Picker is an alternative chooser for granting individual files in file-scoped mode. It requires a restricted browser API key and project number; these are not needed for the built-in Drive browser or Google sign-in.
      </p>
      <label>
        Optional Picker API key
        <input id="gd-api-key" autocomplete="off">
      </label>
      <label>
        Optional Google Cloud project number
        <input id="gd-app-id" inputmode="numeric">
      </label>
      <p>Enable Google Picker API in the same project. Restrict the key to Picker API and your website origins, then save the connection settings.</p>
    </details>
    <p>Only public connection settings are stored in this browser. Access tokens stay in memory.</p>
    <p id="gd-settings-state" role="status" aria-live="polite"></p>
  </details>
  <div class="sd-toolbar">
    <button type="button" id="gd-account">Google account</button>
    <button type="button" id="gd-connect">Connect with Google</button>
    <button type="button" id="gd-disconnect">Disconnect</button>
    <span id="gd-auth" role="status">Not connected</span>
  </div>
  <div class="sd-toolbar">
    <button type="button" id="gd-up">↑ Up</button>
    <strong id="gd-folder">My Drive</strong>
    <button type="button" id="gd-refresh">Refresh</button>
    <button type="button" id="gd-open-item">Open Drive link / ID</button>
    <form id="gd-open-form" hidden>
      <input id="gd-open-reference" aria-label="Google Drive link or ID" placeholder="Drive link or file ID" required>
      <button class="sd-primary">Open</button>
      <button type="button" id="gd-open-cancel">Cancel</button>
    </form>
    <button type="button" id="gd-picker">Choose existing files in Google Picker</button>
    <button type="button" id="gd-mkdir">New folder</button>
    <form id="gd-mkdir-form" hidden>
      <input id="gd-mkdir-name" aria-label="New Drive folder name" placeholder="Folder name" required>
      <button class="sd-primary">Create folder</button>
      <button type="button" id="gd-mkdir-cancel">Cancel</button>
    </form>
  </div>
  <p id="gd-hint"></p>
  <div id="gd-list" role="group" aria-label="Google Drive files"></div>
  <button type="button" id="gd-more" hidden>Load more</button>
  <form id="gd-save-form" hidden>
    <label>
      File name
      <input id="gd-name" required>
    </label>
    <label>
      File format
      <select id="gd-file-type">
        <option value="">Keep exported format</option>
        <option value="document">Google Docs (from DOCX)</option>
        <option value="spreadsheet">Google Sheets (from XLSX)</option>
        <option value="presentation">Google Slides (from PPTX)</option>
      </select>
    </label>
    <label>
      Save mode
      <select id="gd-save-mode">
        <option value="new">Create a new file</option>
        <option value="replace">Replace the selected file</option>
      </select>
    </label>
    <button class="sd-primary">Save to Google Drive</button>
  </form>
  <div class="sd-toolbar">
    <button type="button" class="sd-primary" id="gd-load">Load selected</button>
    <button type="button" id="gd-load-folder">Load this folder</button>
    <button type="button" id="gd-disk">Copy selected to virtual disk</button>
    <button type="button" id="gd-stop" hidden>Cancel transfer</button>
  </div>
  <p id="gd-status" role="status" aria-live="polite"></p>
`;
d.setAttribute("aria-labelledby", "gd-title");
document.body.append(d);
const q = (selector) => d.querySelector(selector);
const status = (message, isError = false) => {
  const output = q("#gd-status");
  output.classList.toggle("sd-error", isError);
  output.setAttribute("role", isError ? "alert" : "status");
  output.setAttribute("aria-live", isError ? "assertive" : "polite");
  output.textContent = message;
};
const localizedText = (source) => window.TLALI18N?.t(source) || source;
const errorMessage = (error) => error?.message || String(error);
const countLabel = (count, singular, plural = singular + "s") =>
  count.toLocaleString() + " " + (count === 1 ? singular : plural);
const filterLabel = document.createElement("label"),
  filterInput = document.createElement("input"),
  filterCount = document.createElement("p");
const filterStatus = document.createElement("p");
filterLabel.id = "gd-filter-label";
filterLabel.append(document.createTextNode("Filter loaded files"));
filterInput.id = "gd-filter";
filterInput.type = "search";
filterInput.setAttribute("aria-label", "Filter loaded Google Drive files");
filterInput.placeholder = "Name or file type";
filterLabel.append(filterInput);
filterCount.id = "gd-filter-count";
filterStatus.className = "gd-sr-only";
filterStatus.setAttribute("role", "status");
filterStatus.setAttribute("aria-live", "polite");
filterStatus.setAttribute("aria-atomic", "true");
q("#gd-hint").after(filterLabel, filterCount);
filterCount.after(filterStatus);
function announceFilterResults() {
  filterStatus.textContent = "";
  requestAnimationFrame(() => {
    if (d.open) filterStatus.textContent = filterCount.textContent;
  });
}
q("#gd-origin").textContent = location.origin;
for (const [selector, key] of [
  ['#gd-client-id', 'clientId'],
  ['#gd-api-key', 'apiKey'],
  ['#gd-app-id', 'appId'],
])
  q(selector).value = config[key] || '';
q('#gd-access').value = config.access === 'all' ? 'all' : 'files';
let siteConfigPromise;
let connectionBaseline = '';
function connectionSnapshot() {
  return JSON.stringify([
    q('#gd-client-id').value,
    q('#gd-api-key').value,
    q('#gd-app-id').value,
    q('#gd-access').value,
  ]);
}
function hasUnsavedConnectionChanges() {
  return connectionSnapshot() !== connectionBaseline;
}
function updateConnectionState() {
  q('#gd-settings-state').textContent =
    !hasUnsavedConnectionChanges()
      ? 'No unsaved connection changes.'
      : 'Unsaved connection settings. Save connection settings to keep them in this browser.';
}
function setConnectionBaseline() {
  connectionBaseline = connectionSnapshot();
  updateConnectionState();
}
window.addEventListener('beforeunload', (event) => {
  if (!hasUnsavedConnectionChanges()) return;
  event.preventDefault();
  event.returnValue = '';
});
for (const selector of ['#gd-client-id', '#gd-api-key', '#gd-app-id', '#gd-access']) {
  const changed = () => {
    updateConnectionState();
  };
  q(selector).addEventListener('input', changed);
  q(selector).addEventListener('change', changed);
}
setConnectionBaseline();
async function siteConfig() {
  if (config.clientId) return;
  if (!siteConfigPromise) {
    siteConfigPromise = fetch(siteConfigURL, {
      credentials: 'same-origin',
      cache: 'no-cache',
    })
      .then(async (response) => {
        if (response.status === 404) return null;
        if (!response.ok)
          throw Error(
            'Google Drive site settings could not be loaded (HTTP ' +
              response.status +
              ').',
          );
        return response.json();
      })
      .catch((error) => {
        siteConfigPromise = null;
        throw Error(
          'Could not load Google Drive site settings: ' + errorMessage(error),
        );
      });
  }
  const value = await siteConfigPromise;
  if (
    !hasUnsavedConnectionChanges() &&
    !config.clientId &&
    typeof value?.clientId === 'string' &&
    /^[\w.-]+\.apps\.googleusercontent\.com$/.test(value.clientId.trim())
  ) {
    config = { ...config, clientId: value.clientId.trim(), access: 'files' };
    q('#gd-client-id').value = config.clientId;
    q('#gd-access').value = 'files';
    q('#gd-settings').open = false;
    setConnectionBaseline();
    controls();
  }
}
function loadScript(src, isReady) {
  return new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = src;
    let settled = false;
    let timeout;

    const fail = (message) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      script.remove();
      reject(Error(message));
    };

    script.onload = () => {
      if (settled) return;
      if (!isReady()) {
        fail(
          "Google libraries loaded without initializing. Check connectivity, content blockers and browser policy, then retry.",
        );
        return;
      }
      settled = true;
      clearTimeout(timeout);
      resolve();
    };
    script.onerror = () =>
      fail(
        "Google libraries could not load. Check connectivity, content blockers and browser policy, then retry.",
      );
    timeout = setTimeout(
      () =>
        fail(
          "Loading Google libraries timed out. Check connectivity and content blockers, then retry.",
        ),
      15000,
    );
    document.head.append(script);
  });
}
function prepareAuth() {
  if (window.google?.accounts?.oauth2) return Promise.resolve();
  if (!authPromise) {
    authPromise = loadScript(
      'https://accounts.google.com/gsi/client',
      () => Boolean(window.google?.accounts?.oauth2),
    ).catch((error) => {
      authPromise = null;
      throw error;
    });
  }
  return authPromise;
}
function connected() {
 if (token && Date.now() >= expires) {
  invalidate();
  status('Google Drive access expired. Connect again to continue.', true);
  return false;
 }
 return Boolean(token);
}

function invalidate() {
 if (expiryTimer) clearTimeout(expiryTimer);
 expiryTimer = null;
 authenticating = false;
 token = '';
 expires = 0;
 grantedAccess = 'files';
 client = null;
 folder = { id: 'root', name: 'My Drive' };
 trail = [];
 nextPage = '';
 selected.clear();
 files = [];
 render();
}

function authState() {
 const isConnected = connected();
 q('#gd-auth').textContent = isConnected
  ? grantedAccess === 'all'
   ? 'Connected · all Drive files (read/write)'
   : 'Connected · file-scoped access'
  : 'Not connected';
 q('#gd-disconnect').disabled = busy || !isConnected;
 q('#gd-save-config').disabled = busy;
 q('#gd-connect').textContent = authenticating ? 'Waiting for Google…' : 'Connect with Google';
 q('#gd-connect').disabled = busy || authenticating || !config.clientId || !window.google?.accounts?.oauth2;

 for (const id of ['#gd-refresh', '#gd-open-item', '#gd-picker', '#gd-mkdir', '#gd-load', '#gd-load-folder', '#gd-disk']) {
  q(id).disabled = busy || !isConnected;
 }
}

function service() {
 if (!connected()) {
  throw Error('Connect Google Drive again before continuing.');
 }
 return client || (client = new Drive.Client({
  getToken: () => connected() ? token : '',
  invalidate,
 }));
}
function controls() {
 authState();
 const isConnected = connected();
 const isLoading = mode === 'load';
 const isSaving = mode === 'save';
 const isDirectoryImport = Boolean(input?.hasAttribute('webkitdirectory'));

 q('#gd-picker').hidden = !config.apiKey || !config.appId;
 q('#gd-up').disabled = busy || !isConnected || !trail.length;
 q('#gd-more').hidden = !nextPage;
 q('#gd-more').disabled = busy || !isConnected;
 q('#gd-save-form button').disabled = busy || !isConnected;
 q('#gd-save-form').inert = busy;
 q('#gd-mkdir-form').inert = busy || !isConnected;
 q('#gd-open-form').inert = busy || !isConnected;
 q('#gd-save-form').hidden = !isSaving;
 q('#gd-load').hidden = !isLoading || isDirectoryImport;
 q('#gd-load-folder').hidden = !isLoading || !isDirectoryImport;
 q('#gd-disk').hidden = mode !== 'browse';
 q('#gd-stop').hidden = !busy;
 q('#gd-folder').textContent = [...trail, folder]
  .map((item) => item.name)
  .join(' › ');
 q('#gd-picker').textContent = isSaving
  ? 'Choose destination folder in Google Picker'
  : 'Choose existing files in Google Picker';

 if (isLoading) {
  q('#gd-hint').textContent = 'Importer accepts: ' + (input?.accept || 'supported files') +
   (isDirectoryImport
    ? ' · choose a folder, then Load this folder.' +
     (grantedAccess === 'all'
      ? ' Accessible subfolders are included.'
      : ' Only individually accessible files are included; folder selection does not grant all descendants.')
    : '');
 } else if (isSaving) {
  q('#gd-hint').textContent = 'New files are created by default. Replacing requires one selected regular file and confirmation.';
 } else {
  q('#gd-hint').textContent = grantedAccess === 'all'
   ? 'Browse Drive directly without an API key. Select files to copy to the virtual disk.'
   : 'File-scoped access lists only files created by or already shared with this suite. For existing files without a Picker API key, select All Drive files in setup and reconnect through Google’s confirmation window.';
 }
}
function render() {
  const list = q("#gd-list");
  clearTimeout(filterTimer);
  filterTimer = 0;
  const query = filterInput.value.trim().normalize("NFKC").toLocaleLowerCase();
  const visibleFiles = query
    ? files.filter((file) =>
        (String(file.name || "") + " " + (file.mimeType || ""))
          .normalize("NFKC")
          .toLocaleLowerCase()
          .includes(query),
      )
    : files;

  list.setAttribute("aria-busy", String(busy));
  list.replaceChildren();
  filterCount.textContent =
    visibleFiles.length.toLocaleString() +
    " matching Drive item" +
    (visibleFiles.length === 1 ? "" : "s") +
    " · " +
    files.length.toLocaleString() +
    " Drive item" +
    (files.length === 1 ? "" : "s") +
    " loaded" +
    (nextPage ? " · load more to include additional files." : ".");

  for (const file of visibleFiles) {
    const isFolder = file.mimeType === Drive.FOLDER,
      row = document.createElement("div"),
      name = document.createElement("button");
    row.className = "sd-row";
    name.type = "button";
    name.textContent = (isFolder ? "▰ " : "▱ ") + file.name;
    name.dataset.driveId = file.id;
    name.className = "sd-entry";
    name.disabled = busy;

    if (isFolder) {
      name.setAttribute("aria-label", "Open folder " + file.name);
    } else {
      name.setAttribute("aria-label", "Select file " + file.name);
      name.setAttribute("aria-pressed", String(selected.has(file.id)));
    }
    name.onclick = () => {
      if (isFolder) {
        run(() => navigate({ id: file.id, name: file.name }, [...trail, folder]));
      } else if (selected.has(file.id)) {
        selected.delete(file.id);
        name.setAttribute("aria-pressed", "false");
        status(selected.size + " file" + (selected.size === 1 ? "" : "s") + " selected.");
      } else {
        selected.set(file.id, file);
        name.setAttribute("aria-pressed", "true");
        status(selected.size + " file" + (selected.size === 1 ? "" : "s") + " selected.");
      }
    };

    const meta = document.createElement("span");
    meta.className = "sd-detail";
    meta.textContent = isFolder
      ? "Folder"
      : file.size
        ? Math.ceil(Number(file.size) / 1024) + " KB"
        : file.mimeType;
    row.append(name, meta);
    list.append(row);
  }

  if (!visibleFiles.length) {
    const empty = document.createElement("p");
    if (query) {
      empty.textContent =
        "No loaded files match this filter." +
        (nextPage ? " Load more files to search further." : "");
      const clear = document.createElement("button");
      clear.type = "button";
      clear.textContent = "Clear file filter";
      clear.onclick = () => {
        clearTimeout(filterAnnouncementTimer);
        filterAnnouncementTimer = 0;
        filterInput.value = "";
        render();
        announceFilterResults();
        filterInput.focus();
      };
      list.append(empty, clear);
    } else {
      empty.textContent = nextPage
        ? "No files on this page. Load more to continue browsing."
        : connected()
          ? grantedAccess === "all"
            ? "This folder has no accessible files. Refresh or open a Drive folder link."
            : "No files are available to this app here. Save a new file, or choose All Drive files in setup and reconnect to browse existing content without an API key."
          : "Connect to browse Google Drive.";
      list.append(empty);
    }
  }
  controls();
}
filterInput.addEventListener("input", () => {
  clearTimeout(filterTimer);
  clearTimeout(filterAnnouncementTimer);
  q("#gd-list").setAttribute("aria-busy", "true");
  filterTimer = setTimeout(() => {
    filterTimer = 0;
    render();
  }, 120);
  filterAnnouncementTimer = setTimeout(() => {
    filterAnnouncementTimer = 0;
    announceFilterResults();
  }, 650);
});
async function refresh(more = false, { announce = true } = {}) {
  let page;
  try {
    page = await service().list(
      folder.id,
      more ? nextPage : "",
      controller?.signal,
    );
  } catch (error) {
    if (error?.name === 'AbortError') throw error;
    const retainedList = files.length
      ? ' Previously loaded Drive items remain visible.'
      : ' No Drive items were changed.';
    throw Error(errorMessage(error) + retainedList);
  }
  if (!more) {
    selected.clear();
    files = [];
  }
  files.push(...(page.files || []));
  nextPage = page.nextPageToken || "";
  render();
  if (announce) {
    status(
      "Loaded " +
        countLabel(files.length, "Drive item") +
        (nextPage ? " · more available." : "."),
    );
  }
}
async function refreshAfterRemoteMutation(successMessage) {
  status(successMessage);
  try {
    await refresh(false, { announce: false });
  } catch (error) {
    status(
      successMessage + ' The folder list could not refresh: ' + errorMessage(error),
      true,
    );
  }
}
async function navigate(nextFolder, nextTrail) {
  const previousFolder = folder;
  const previousTrail = trail;
  folder = nextFolder;
  trail = nextTrail;
  try {
    await refresh();
  } catch (error) {
    folder = previousFolder;
    trail = previousTrail;
    throw error;
  }
}
async function run(fn) {
  const waitingMessage =
    "A Google Drive action is already running. Wait for it to finish.";
  if (busy) {
    status(waitingMessage);
    return;
  }

  const activeElement = document.activeElement;
  const driveId = activeElement?.dataset.driveId || "";
  const focusFallback = driveId ? "#gd-up" : "#gd-refresh";
  busy = true;
  controller = new AbortController();
  render();
  status("Working…");
  try {
    await fn();
  } catch (error) {
    const message =
      error?.name === "AbortError"
        ? "Transfer cancelled. Completed remote writes are retained; refresh to check the destination."
        : errorMessage(error);
    status(message, true);
  } finally {
    busy = false;
    controller = null;
    render();
    if (["Working…", waitingMessage].includes(q("#gd-status").textContent)) {
      status("Action complete.");
    }
    if (d.open) {
      const canRestore =
        activeElement?.isConnected &&
        !activeElement.disabled &&
        activeElement.getClientRects().length;
      const restoredItem = driveId &&
        [...q("#gd-list").querySelectorAll("[data-drive-id]")].find(
          (item) => item.dataset.driveId === driveId,
        );
      if (canRestore) {
        activeElement.focus({ preventScroll: true });
      } else if (restoredItem && !restoredItem.disabled && restoredItem.getClientRects().length) {
        restoredItem.focus({ preventScroll: true });
      } else {
        const fallback = q(focusFallback);
        if (fallback && !fallback.disabled && fallback.getClientRects().length) {
          fallback.focus();
        }
      }
    }
  }
}
function documents() {
  return {
    read: (...args) => service().readDocument(...args),
    create: (...args) => service().createDocument(...args),
    write: (...args) => service().writeDocument(...args),
  };
}
function dismiss() {
  if (busy) {
    status('Cancel the transfer before closing.', true);
    return;
  }
  clearTimeout(filterTimer);
  clearTimeout(filterAnnouncementTimer);
  filterTimer = 0;
  filterAnnouncementTimer = 0;
  generation++;
  authenticating = false;
  d.close();
  pending = null;
  input = null;
  resolveSave?.(false);
  resolveSave = null;
  resolveConnect?.(null);
  resolveConnect = null;
  controls();
}
q('#gd-account').onclick = () =>
  SuiteDiskUI.googleAccount().catch((error) => status(errorMessage(error), true));
q('#gd-close').onclick = dismiss;
d.addEventListener('cancel', (event) => {
  event.preventDefault();
  dismiss();
});
d.addEventListener('keydown', (event) => event.stopPropagation());
q('#gd-stop').onclick = () => controller?.abort();
q('#gd-save-config').onclick = () => {
  if (busy) return;
  const next = {
    clientId: q('#gd-client-id').value.trim(),
    apiKey: q('#gd-api-key').value.trim(),
    appId: q('#gd-app-id').value.trim(),
    access: q('#gd-access').value,
  };
  if (!/^[\w.-]+\.apps\.googleusercontent\.com$/.test(next.clientId)) {
    status('Enter a valid Google Web OAuth client ID.', true);
    return;
  }
  if (next.appId && !/^\d+$/.test(next.appId)) {
    status('Project number must contain digits.', true);
    return;
  }
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
    configStorageUnavailable = false;
    generation++;
    config = next;
    setConnectionBaseline();
    invalidate();
    status(
      'Settings saved. Connect with Google and approve the confirmation window. No API key is required.',
    );
  } catch {
    status('Browser storage is unavailable. Configuration could not be saved.', true);
  }
};
q('#gd-connect').onclick = () => {
 if (busy || authenticating || !config.clientId) return;
 const own = ++generation;
 const access = config.access === 'all' ? 'all' : 'files';
 const scope = SCOPES[access];
 authenticating = true;
 controls();

 try {
  const oauth = google.accounts.oauth2;
  oauth.initTokenClient({
   client_id: config.clientId,
   scope,
   include_granted_scopes: false,
   callback: (response) => {
    if (own !== generation) return;
    authenticating = false;
    controls();
    if (response.error || !response.access_token) {
     status('Google sign-in failed: ' + (response.error || 'no access token'), true);
     return;
    }
    if (oauth.hasGrantedAllScopes && !oauth.hasGrantedAllScopes(response, scope)) {
     status('Google Drive file access was not granted.', true);
     return;
    }

    grantedAccess = access;
    token = response.access_token;
    expires = Date.now() + (Number(response.expires_in) || 3600) * 1000 - 30000;
    client = null;
    folder = { id: 'root', name: 'My Drive' };
    trail = [];
    if (expiryTimer) clearTimeout(expiryTimer);
    expiryTimer = setTimeout(() => {
     if (token && Date.now() >= expires) {
      invalidate();
      status('Google Drive access expired. Connect again to continue.', true);
     }
    }, Math.max(0, expires - Date.now()));

    status('Connected.');
    if (resolveConnect) {
     const done = resolveConnect;
     resolveConnect = null;
     d.close();
     done(documents());
     render();
    } else {
     run(() => refresh());
    }
   },
   error_callback: (error) => {
    if (own === generation) {
     authenticating = false;
     controls();
     status(
      'Google sign-in did not finish: ' +
       (error.type || 'popup closed or blocked') +
       '. Allow popups and try again.',
      true,
     );
    }
   },
  }).requestAccessToken({ prompt: 'consent select_account' });
 } catch (error) {
  authenticating = false;
  controls();
  status(errorMessage(error), true);
 }
};
q('#gd-disconnect').onclick = () => {
  if (busy) return;
  const previous = token;
  generation++;
  invalidate();
  status('Disconnected from this page.');
  if (previous && window.google?.accounts?.oauth2)
    google.accounts.oauth2.revoke(previous, () => {});
};
q('#gd-refresh').onclick = () => run(() => refresh());
q('#gd-more').onclick = () => run(() => refresh(true));
q('#gd-up').onclick = () =>
  run(async () => {
    if (trail.length) await navigate(trail.at(-1), trail.slice(0, -1));
  });
q('#gd-mkdir').onclick = () => {
  q('#gd-mkdir').hidden = true;
  q('#gd-mkdir-form').hidden = false;
  q('#gd-mkdir-name').value = '';
  q('#gd-mkdir-name').focus();
};
q('#gd-mkdir-cancel').onclick = () => {
  q('#gd-mkdir-form').hidden = true;
  q('#gd-mkdir').hidden = false;
  q('#gd-mkdir').focus();
};
q('#gd-mkdir-name').onkeydown = (event) => {
  if (!event.isComposing && event.key === 'Escape') {
    event.preventDefault();
    q('#gd-mkdir-cancel').click();
  }
};
q('#gd-mkdir-form').onsubmit = event => {
 event.preventDefault();
 run(async () => {
  const name = q('#gd-mkdir-name').value.trim();
  if (!name) throw Error('Enter a folder name.');
  await service().mkdir(name, folder.id, controller.signal);
  q('#gd-mkdir-form').hidden = true;
  q('#gd-mkdir').hidden = false;
  await refreshAfterRemoteMutation('Folder created.');
 }).then(() => {
  if (!q('#gd-mkdir').hidden) q('#gd-mkdir').focus();
 });
};
q('#gd-open-item').onclick = () => {
  q('#gd-open-item').hidden = true;
  q('#gd-open-form').hidden = false;
  q('#gd-open-reference').value = '';
  q('#gd-open-reference').focus();
};
q('#gd-open-cancel').onclick = () => {
  q('#gd-open-form').hidden = true;
  q('#gd-open-item').hidden = false;
  q('#gd-open-item').focus();
};
q('#gd-open-reference').onkeydown = (event) => {
  if (!event.isComposing && event.key === 'Escape') {
    event.preventDefault();
    q('#gd-open-cancel').click();
  }
};
q('#gd-open-form').onsubmit = event => {
 event.preventDefault();
 let openedFolder = false;
 let selectedFileId = '';
 run(async () => {
  const reference = q('#gd-open-reference').value.trim();
  const file = await service().metadata(Drive.parseReference(reference), controller.signal);
  if (file.mimeType === Drive.FOLDER) {
   const nextTrail = file.id === 'root' ? [] : [{ id: 'root', name: 'My Drive' }];
   await navigate({ id: file.id, name: file.name }, nextTrail);
   openedFolder = true;
   status('Folder opened.');
  } else {
   files = [file];
   selected = new Map([[file.id, file]]);
   nextPage = '';
   render();
   selectedFileId = file.id;
   status('File selected. Use Load selected, or explicitly choose Replace when saving.');
  }
  q('#gd-open-form').hidden = true;
  q('#gd-open-item').hidden = false;
 }).then(() => {
  const up = q('#gd-up');
  const target = openedFolder
   ? (up.disabled ? q('#gd-refresh') : up)
   : [...q('#gd-list').querySelectorAll('[data-drive-id]')]
    .find(item => item.dataset.driveId === selectedFileId);
  if (target && !target.disabled) {
   if (openedFolder) target.focus();
   else target.focus({ preventScroll: true });
  }
 });
};
function acceptsFile(file, rules) {
  if (!rules.length) return true;
  const name = file.name.toLowerCase();
  const type = file.type.toLowerCase();
  return rules.some((rule) => {
    if (rule === '*/*') return true;
    if (rule.startsWith('.')) return name.endsWith(rule);
    if (rule.endsWith('/*')) return type.startsWith(rule.slice(0, -1));
    return type === rule;
  });
}
async function deliver(entries) {
  if (!input?.isConnected)
    throw Error('The importer is no longer available. Open it again.');
  if (!entries.length) throw Error('Select at least one file.');
  if (!input.multiple && entries.length !== 1)
    throw Error('This importer accepts one file at a time.');

  const rules = (input.accept || '')
    .toLowerCase()
    .split(',')
    .map((rule) => rule.trim())
    .filter(Boolean);
  for (const file of entries) {
    if (!acceptsFile(file, rules))
      throw Error('Unsupported file for this importer: ' + file.name);
  }

  const transfer = new DataTransfer();
  for (const entry of entries) {
    const file = new File([entry.blob], entry.name, { type: entry.type });
    if (entry.relativePath)
      Object.defineProperty(file, 'webkitRelativePath', { value: entry.relativePath });
    transfer.items.add(file);
  }

  const target = input;
  target.files = transfer.files;
  d.close();
  input = null;
  mode = 'browse';
  try {
    if (target.onchange) await target.onchange({ target });
    else target.dispatchEvent(new Event('change', { bubbles: true }));
  } catch (error) {
    if (!d.open) d.showModal();
    throw Error(
      'The files reached the importer, but it could not finish: ' +
        (error?.message || String(error)) +
        '. Reopen the importer and try again.',
    );
  }
}
q('#gd-load').onclick = () =>
  run(async () => {
    if (!selected.size) throw Error('Select files to load.');
    if (!input.multiple && selected.size !== 1)
      throw Error('This importer accepts one file at a time.');
    const entries = [];
    for (const file of selected.values()) {
      status('Loading ' + file.name + '…');
      entries.push(await service().download(file, controller.signal));
    }
    await deliver(entries);
  });
q('#gd-load-folder').onclick = () =>
  run(async () => {
    status('Loading folder structure…');
    const entries = await service().tree(
      folder.id,
      Drive.filename(folder.name),
      controller.signal,
    );
    await deliver(entries);
  });
q('#gd-disk').onclick = () =>
  run(async () => {
    if (!selected.size) throw Error('Select files to copy.');

    const entries = [],
      selectedFiles = [...selected.values()];
    for (const [index, file] of selectedFiles.entries()) {
      status(
        'Downloading ' +
          (index + 1) +
          ' of ' +
          selectedFiles.length +
          ': ' +
          file.name +
          '…',
      );
      entries.push(await service().download(file, controller.signal));
    }

    const paths = new Set();
    for (const file of entries) {
      if (paths.has(file.name))
        throw Error('Selected files have duplicate names. Copy them separately.');
      paths.add(file.name);
    }

    const destinations = [];
    for (const file of entries) {
      const existing = await SuiteDisk.get(file.name);
      if (existing?.kind === 'folder')
        throw Error('A virtual folder already uses ' + file.name);
      destinations.push({ file, existing });
    }

    const replacements = destinations.filter(({ existing }) => existing);
    if (replacements.length) {
      const names = replacements.slice(0, 5).map(({ file }) => file.name),
        remaining = replacements.length - names.length,
        list = names.join('\n') +
          (remaining ? '\n…and ' + countLabel(remaining, 'more file') : '');
      if (
        !confirm(
          'Replace ' +
            countLabel(replacements.length, 'existing virtual disk file') +
            '?\n\n' +
            list,
        )
      ) {
        status('Copy canceled. No files were written.');
        return;
      }
    }

    let copied = 0;
    for (const { file, existing } of destinations) {
      try {
        status(
          'Copying ' +
            (copied + 1) +
            ' of ' +
            destinations.length +
            ': ' +
            file.name +
            '…',
        );
        await SuiteDisk.write(file.name, file.blob, {
          overwrite: !!existing,
          revision: existing?.revision,
        });
        copied++;
      } catch (error) {
        throw Error(
          'Copy stopped after ' +
            countLabel(copied, 'file') +
            ' of ' +
            countLabel(entries.length, 'file') +
            ': ' +
            errorMessage(error),
        );
      }
    }
    status('Copied ' + countLabel(copied, 'file') + ' to the virtual disk root.');
  });
q('#gd-save-form').onsubmit = (event) => {
  event.preventDefault();
  run(async () => {
    if (!pending) throw Error('There is no pending export.');
    let replace = null;
    if (q('#gd-save-mode').value === 'replace') {
      if (selected.size !== 1)
        throw Error('Select exactly one existing file to replace.');
      replace = [...selected.values()][0];
      if (replace.mimeType === Drive.FOLDER) throw Error('Select a file, not a folder.');
      if (!confirm('Replace “' + replace.name + '” in Google Drive?')) {
        status('Replacement canceled. The Drive file and pending export are unchanged.');
        return;
      }
    }

    status('Saving to Google Drive…');
    const result = await service().save({
      name: q('#gd-name').value.trim(),
      blob: pending.blob,
      parent: folder.id,
      replace,
      nativeType: q('#gd-file-type').value || null,
      signal: controller.signal,
    });
    pending = null;
    mode = 'browse';
    const successMessage = 'Saved ' + result.name + ' to Google Drive.';
    resolveSave?.(true);
    resolveSave = null;
    await refreshAfterRemoteMutation(successMessage);
  });
};
async function picker() {
  const openingGeneration = generation;
  if (!config.apiKey || !config.appId) {
    q('#gd-settings').open = true;
    throw Error(
      'Google Picker is optional. Browse existing files without an API key by selecting All Drive files in setup and reconnecting with Google.',
    );
  }
  if (!pickerPromise) {
    pickerPromise = (async () => {
      if (!window.gapi?.load)
        await loadScript('https://apis.google.com/js/api.js', () => Boolean(window.gapi?.load));
      await new Promise((resolve, reject) =>
        gapi.load('picker', {
          callback: resolve,
          onerror: () => reject(Error('Google Picker failed to load.')),
          timeout: 15000,
          ontimeout: () => reject(Error('Google Picker timed out.')),
        }),
      );
    })().catch((error) => {
      pickerPromise = null;
      throw error;
    });
  }
  await pickerPromise;
  if (openingGeneration !== generation || !d.open) return;

  const chooseFolder = mode === 'save' || input?.hasAttribute('webkitdirectory'),
    view = new google.picker.DocsView()
      .setIncludeFolders(true)
      .setSelectFolderEnabled(chooseFolder);
  if (chooseFolder) view.setMimeTypes(Drive.FOLDER);

  const own = generation;
  let builder = new google.picker.PickerBuilder()
    .setDeveloperKey(config.apiKey)
    .setAppId(config.appId)
    .setOAuthToken(token)
    .setOrigin(location.origin)
    .addView(view)
    .setCallback((data) => {
      if (own !== generation) return;
      if (
        data.action !== google.picker.Action.PICKED &&
        data.action !== google.picker.Action.CANCEL
      )
        return;
      if (!d.open) d.showModal();
      q('#gd-picker').focus({ preventScroll: true });
      if (data.action !== google.picker.Action.PICKED) return;

      run(async () => {
        const docs = data.docs || [];
        if (!docs.length) return;
        if (chooseFolder) {
          const file = await service().metadata(docs[0].id, controller.signal);
          if (file.mimeType !== Drive.FOLDER) throw Error('Choose a folder.');
          await navigate(
            { id: file.id, name: file.name },
            [{ id: 'root', name: 'My Drive' }],
          );
          status('Folder selected.');
          return;
        }

        const chosen = [];
        for (const doc of docs)
          chosen.push(await service().metadata(doc.id, controller.signal));
        if (mode === 'load') {
          const entries = [];
          for (const file of chosen)
            entries.push(await service().download(file, controller.signal));
          await deliver(entries);
        } else {
          files = chosen;
          selected = new Map(chosen.map((file) => [file.id, file]));
          render();
          status('Files shared with the suite. Copy selected files to the virtual disk.');
        }
      });
    });
  if (!chooseFolder && (mode === 'browse' || input?.multiple))
    builder = builder.enableFeature(google.picker.Feature.MULTISELECT_ENABLED);
  const browser = builder.build();
  d.close();
  browser.setVisible(true);
}
q('#gd-picker').onclick = () => {
  if (!connected()) {
    status('Connect Google Drive first.', true);
    return;
  }
  picker().catch((error) => {
    if (!d.open) d.showModal();
    status(errorMessage(error), true);
  });
};
async function open(next = 'browse', value = null) {
  if (busy || resolveSave || resolveConnect)
    throw Error('Finish or close the current Google Drive operation first.');
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) || '{}');
    configStorageUnavailable = false;
    if (
      !hasUnsavedConnectionChanges() &&
      saved.clientId &&
      saved.clientId !== config.clientId
    ) {
      config = { ...config, clientId: saved.clientId };
      q('#gd-client-id').value = config.clientId;
      setConnectionBaseline();
      invalidate();
    }
  } catch {
    configStorageUnavailable = true;
  }

  generation++;
  authenticating = false;
  mode = next;
  q('#gd-open-form').hidden = true;
  q('#gd-open-item').hidden = false;
  q('#gd-open-reference').value = '';
  q('#gd-mkdir-form').hidden = true;
  q('#gd-mkdir').hidden = false;
  q('#gd-mkdir-name').value = '';
  input = next === 'load' ? value : null;
  pending = next === 'save' ? value : null;
  selected.clear();
  status('');
  if (configStorageUnavailable) {
    status(
      localizedText(
        'Saved Google Drive settings could not be read. Verify them before connecting.',
      ),
      true,
    );
  }
  q('#gd-title').textContent =
    next === 'save'
      ? 'Save to Google Drive'
      : next === 'load'
        ? 'Load from Google Drive'
        : 'Google Drive';
  q('#gd-settings').open = !config.clientId;

  if (pending) {
    q('#gd-name').value = pending.name;
    q('#gd-save-mode').value = 'new';
    const kind = Object.entries(Drive.formats).find(
      ([key, format]) =>
        ['document', 'spreadsheet', 'presentation'].includes(key) &&
        (pending.name.toLowerCase().endsWith(format[1]) ||
          pending.blob.type === format[0]),
    )?.[0];
    for (const option of q('#gd-file-type').options)
      option.disabled = !!option.value && option.value !== kind;
    q('#gd-file-type').value = pending.nativeType || '';
  }

  render();
  if (!d.open) d.showModal();
  siteConfig().catch((error) => status(errorMessage(error), true));
  prepareAuth().then(authState).catch((error) => status(errorMessage(error), true));
  if (connected()) {
    await run(() => refresh());
    (next === 'save' ? q('#gd-name') : q('#gd-filter')).focus();
  } else {
    (config.clientId ? q('#gd-connect') : q('#gd-client-id')).focus();
  }
}
window.SuiteGoogleDriveUI = {
  open,
  isConnected: connected,
  documents,
  connect: async () => {
    if (connected()) return documents();
    await open('browse');
    return new Promise((resolve) => {
      resolveConnect = resolve;
    });
  },
  load: (fileInput) => open('load', fileInput),
  save: async (file) => {
    await open('save', file);
    return new Promise((resolve) => {
      resolveSave = resolve;
    });
  },
};
})();
