/* Optional GIS account sign-in. ID credentials stay in memory and are verified by the suite server. */
(function () {
  'use strict';

  const scriptBase = new URL('./', document.currentScript.src);
  const KEY = 'suite-google-drive-config-v1';
  const q = id => document.getElementById(id);
  const errorMessage = error => error?.message || String(error);
  const localizedText = source => window.TLALI18N?.t(source) || source;

  let library,
    clientId = '',
    configuredId = '',
    profile = null,
    nonce = '',
    generation = 0,
    openSequence = 0,
    verifying = false,
    expiryTimer,
    accountOrigin = null,
    deviceSession = null,
    deviceTimer = null,
    deviceDeadline = 0,
    deviceInterval = 5,
    method = 'device',
    configStorageUnavailable = false,
    methodStorageUnavailable = false;

  const dialog = document.createElement('dialog');
  dialog.id = 'suite-google-account';
  dialog.setAttribute('aria-labelledby', 'ga-title');
  dialog.innerHTML = `
    <div class="ga-heading">
      <h2 id="ga-title">Sign in with Google</h2>
      <button type="button" id="ga-close" aria-label="Close Google account">×</button>
    </div>
    <div id="ga-device">
      <p>Get a code, then enter it on Google’s verification page.</p>
      <button type="button" class="ga-primary" id="ga-device-start">Get sign-in code</button>
      <div id="ga-device-code" hidden>
        <strong id="ga-user-code" tabindex="-1"></strong>
        <div class="ga-actions">
          <button type="button" id="ga-copy-code">Copy code</button>
          <a id="ga-verification-url" target="_blank" rel="noopener noreferrer">Continue on Google ↗</a>
        </div>
        <p id="ga-device-progress" aria-live="off"></p>
        <button type="button" id="ga-device-cancel">Cancel</button>
      </div>
      <details id="ga-device-settings">
        <summary>Device sign-in setup</summary>
        <p>Create a <strong>TVs and Limited Input devices</strong> OAuth client in Google Cloud, then enter its credentials. Saved privately on this server.</p>
        <label>Client ID<input id="ga-device-client" autocomplete="off"></label>
        <label>Client secret<input id="ga-device-secret" type="password" autocomplete="new-password" placeholder="Leave blank to keep the saved secret"></label>
        <button type="button" id="ga-device-save">Save setup</button>
        <p id="ga-device-config-status"></p>
        <a href="https://developers.google.com/identity/protocols/oauth2/limited-input-device?hl=de#creatingcred" target="_blank" rel="noopener">Create Google credentials ↗</a>
      </details>
      <p class="ga-note">Google limits this method to eligible TVs and limited-input devices. For desktop browsers, choose Browser in More options.</p>
    </div>
    <div id="ga-signed-out">
      <div id="ga-google-button"></div>
      <button type="button" id="ga-one-tap">Try One Tap</button>
      <p id="ga-unavailable">Add your public client ID in More options to enable browser sign-in.</p>
    </div>
    <div id="ga-profile" hidden>
      <strong id="ga-name"></strong>
      <p id="ga-email"></p>
      <button type="button" id="ga-sign-out">Sign out</button>
    </div>
    <p id="ga-status" role="status" aria-live="polite"></p>
    <details id="ga-more">
      <summary>More options</summary>
      <label>
        Sign-in method
        <select id="ga-method">
          <option value="device">Device code · TVs / limited-input devices</option>
          <option value="browser">Browser · Google Identity Services</option>
        </select>
      </label>
      <p id="ga-method-status" role="status" aria-live="polite" aria-atomic="true"></p>
      <details id="ga-settings">
        <summary>Browser sign-in setup</summary>
        <p>Use a Web application OAuth client with this authorized origin: <code id="ga-origin"></code>.</p>
        <label>Public OAuth client ID<input id="ga-client-id" autocomplete="off" placeholder="…apps.googleusercontent.com"></label>
        <button type="button" id="ga-save">Save browser setup</button>
        <p id="ga-config-note"></p>
        <p class="ga-note">Browser token verification requires <code>server/requirements-google.txt</code> on the server.</p>
      </details>
      <button type="button" id="ga-drive">Connect Google Drive</button>
      <p class="ga-note">Drive consent is separate. Sign-in displays your verified account on this page; it does not restrict access to the local suite.</p>
    </details>
  `;
  document.body.append(dialog);
  const css = document.createElement('link');
  css.rel = 'stylesheet';
  css.href = new URL('google-identity.css?v=account-touch-input-zoom-20261213', scriptBase);
  document.head.append(css);
  q('ga-origin').textContent = location.origin;
  q('ga-method').setAttribute('aria-describedby', 'ga-method-status');
  dialog.addEventListener('keydown', event => event.stopPropagation());
function status(text, isError = false) {
  const output = q('ga-status');
  output.classList.toggle('ga-error', isError);
  output.setAttribute('role', isError ? 'alert' : 'status');
  output.setAttribute('aria-live', isError ? 'assertive' : 'polite');
  output.textContent = text;
}

function valid(value) {
  if (
    typeof value !== 'string' ||
    !/^[\w.-]+\.apps\.googleusercontent\.com$/.test(value)
  ) {
    throw Error('Enter a valid public Google Web OAuth client ID.');
  }
  return value;
}
async function loadGIS() {
  if (window.google?.accounts?.id) return;
  if (!library) {
    library = new Promise((resolve, reject) => {
      let tag = document.querySelector(
        'script[src="https://accounts.google.com/gsi/client"]',
      );
      let owned = false;
      if (!tag) {
        tag = document.createElement('script');
        tag.src = 'https://accounts.google.com/gsi/client';
        tag.async = true;
        owned = true;
      }

      const timer = setTimeout(
        () =>
          finish(
            Error(
              'Google sign-in could not load. Check connectivity and content blockers, then reopen this window.',
            ),
          ),
        15000,
      );
      function finish(error) {
        clearTimeout(timer);
        tag.removeEventListener('load', loaded);
        tag.removeEventListener('error', failed);
        if (error) {
          if (owned) tag.remove();
          reject(error);
        } else {
          resolve();
        }
      }
      function loaded() {
        finish(
          window.google?.accounts?.id
            ? null
            : Error('Google Identity Services sign-in is unavailable.'),
        );
      }
      function failed() {
        finish(
          Error('Google sign-in could not load. Check network access and content blockers.'),
        );
      }

      tag.addEventListener('load', loaded);
      tag.addEventListener('error', failed);
      if (owned) document.head.append(tag);
    }).catch((error) => {
      library = null;
      throw error;
    });
  }
  return library;
}
function render() {
  const signed = !!profile && profile.expiresAt > Date.now();
  if (!signed) profile = null;

  q('ga-profile').hidden = !signed;
  q('ga-signed-out').hidden = signed || method !== 'browser';
  q('ga-settings').hidden = method !== 'browser';
  q('ga-device').hidden = signed || method !== 'device';
  q('ga-title').textContent = signed ? 'Google account' : 'Sign in with Google';
  q('ga-method').value = method;
  q('ga-name').textContent = profile?.name || '';
  q('ga-email').textContent = profile?.email || '';
  q('ga-one-tap').disabled = !clientId || !window.google?.accounts?.id || verifying;
  q('ga-save').disabled = verifying;
  for (const button of document.querySelectorAll('[data-suite-google-account]')) {
    button.textContent = signed ? 'Google · ' + profile.name : 'Google account';
  }
}
function focusAccountControl() {
  if (!dialog.open) return;
  if (profile) {
    q('ga-sign-out').focus();
  } else if (method === 'device') {
    (q('ga-device-start').disabled ? q('ga-device-client') : q('ga-device-start')).focus();
  } else {
    (clientId ? q('ga-one-tap') : q('ga-client-id')).focus();
  }
}
function clearAccount(
  message = 'Signed out of this app. Drive consent is managed separately.',
  reinitialize = true,
) {
  generation++;
  clearTimeout(expiryTimer);
  profile = null;
  nonce = '';
  verifying = false;
  cancelDevice();
  window.google?.accounts?.id?.cancel();
  window.google?.accounts?.id?.disableAutoSelect();
  render();
  status(message);
  window.dispatchEvent(new CustomEvent('suite-google-account-change', { detail: null }));
  focusAccountControl();

  if (dialog.open && reinitialize) {
    const operation = method === 'browser' ? initialize() : deviceSettings();
    const ticket = generation;
    operation.catch((error) => {
      if (ticket === generation && dialog.open) status(errorMessage(error), true);
    });
  }
}
async function credential(response, ticket, expectedNonce) {
  if (ticket !== generation || !dialog.open || verifying) return;
  if (!response?.credential) {
    status('Google returned no account credential. Try signing in again.', true);
    return;
  }

  verifying = true;
  render();
  status('Verifying your Google account…');
  let signedIn = false;
  try {
    let result;
    try {
      result = await fetch('/api/google/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Architex-Request': '1' },
        credentials: 'same-origin',
        redirect: 'error',
        body: JSON.stringify({
          credential: response.credential,
          clientId,
          nonce: expectedNonce,
        }),
      });
    } catch {
      throw Error(
        'Could not reach the suite server. Start server/server.py to verify Google sign-in, then try again.',
      );
    }
    let value;
    try {
      value = await result.json();
    } catch {
      throw Error('Start or update server/server.py to verify Google sign-in.');
    }
    if (!result.ok) {
      throw Error(value.error || 'Google sign-in verification failed.');
    }
    if (ticket !== generation || !dialog.open) return;
    if (
      value.verified !== true ||
      value.clientId !== clientId ||
      typeof value.sub !== 'string' ||
      typeof value.name !== 'string' ||
      typeof value.email !== 'string' ||
      !Number.isFinite(value.expiresAt) ||
      value.expiresAt <= Date.now()
    ) {
      throw Error('The server returned an invalid account confirmation.');
    }

    profile = {
      sub: value.sub,
      name: value.name,
      email: value.email,
      expiresAt: value.expiresAt,
      clientId: value.clientId,
    };
    signedIn = true;
    clearTimeout(expiryTimer);
    expiryTimer = setTimeout(
      () => clearAccount('Your sign-in expired. Sign in again.'),
      Math.min(2147483647, value.expiresAt - Date.now()),
    );
    google.accounts.id.cancel();
    status('Signed in. Use Connect Google Drive to grant access to files.');
    window.dispatchEvent(
      new CustomEvent('suite-google-account-change', {
        detail: { ...profile },
      }),
    );
  } catch (error) {
    if (ticket === generation) status(errorMessage(error), true);
  } finally {
    if (ticket === generation) {
      verifying = false;
      render();
      if (signedIn) focusAccountControl();
    }
  }
}
async function initialize() {
  if (method !== 'browser') {
    render();
    return;
  }

  const own = ++generation;
  nonce = crypto.randomUUID().replaceAll('-', '') + crypto.randomUUID().replaceAll('-', '');
  const expected = nonce;
  q('ga-google-button').replaceChildren();
  q('ga-unavailable').hidden = !!clientId;
  q('ga-settings').open = !clientId;
  render();
  if (!clientId) return;

  status('Loading Google sign-in…');
  await loadGIS();
  if (own !== generation || !dialog.open) return;
  google.accounts.id.initialize({
    client_id: clientId,
    callback: (response) => credential(response, own, expected),
    nonce: expected,
    auto_select: false,
    cancel_on_tap_outside: true,
    use_fedcm_for_prompt: true,
    ux_mode: 'popup',
  });
  google.accounts.id.renderButton(q('ga-google-button'), {
    type: 'standard',
    theme: 'outline',
    size: 'large',
    text: 'signin_with',
    shape: 'pill',
  });
  status(
    profile
      ? 'Signed in.'
      : 'Choose Sign in with Google, or try the optional One Tap prompt.',
  );
  render();
}
function updateConfigNote() {
  const configNote = configuredId
    ? 'This installation configures the public client ID. Change the site configuration file to use a different client.'
    : 'Only the public client ID is stored locally. Account credentials and profile details are kept in memory.';
  q('ga-config-note').textContent = configStorageUnavailable
    ? configNote + ' ' + localizedText('Browser storage is unavailable; the sign-in method and locally entered client ID may reset after reload.')
    : configNote;
}

async function settings() {
  let saved = {};
  try {
    const value = JSON.parse(localStorage.getItem(KEY) || '{}');
    configStorageUnavailable = false;
    if (value && typeof value === 'object' && !Array.isArray(value)) saved = value;
  } catch {
    configStorageUnavailable = true;
  }

  try {
    const response = await fetch(new URL('google-drive-config.json', scriptBase), {
      cache: 'no-cache',
      credentials: 'same-origin',
    });
    const value = response.ok ? await response.json() : null;
    if (value?.clientId) configuredId = valid(value.clientId.trim());
  } catch {}

  clientId = configuredId || (typeof saved.clientId === 'string' ? saved.clientId : '');
  if (clientId) {
    try {
      clientId = valid(clientId);
    } catch {
      clientId = '';
    }
  }
  if (profile && profile.method !== 'device' && profile.clientId !== clientId) {
    clearAccount('The Google client configuration changed. Sign in again.', false);
  }
  q('ga-client-id').value = clientId;
  q('ga-client-id').readOnly = !!configuredId;
  updateConfigNote();
}
async function open() {
  const own = ++openSequence;
  q('ga-more').open = false;
  if (!dialog.open) {
    accountOrigin = document.activeElement;
    dialog.showModal();
  }
  status('');
  try {
    await settings();
    if (own !== openSequence || !dialog.open) return;
    try {
      method = localStorage.getItem('suite-google-signin-method') || 'device';
      methodStorageUnavailable = false;
    } catch {
      methodStorageUnavailable = true;
    }
    q('ga-method-status').textContent = methodStorageUnavailable
      ? localizedText('Browser storage is unavailable; this sign-in method may reset after reload.')
      : '';
    if (!['browser', 'device'].includes(method)) method = 'device';
    render();
    if (method === 'browser') {
      q('ga-more').open = !clientId;
      await initialize();
    } else {
      await deviceSettings();
    }
    if (own !== openSequence || !dialog.open) return;

    focusAccountControl();
  } catch (error) {
    if (own !== openSequence || !dialog.open) return;
    status(errorMessage(error), true);
    q('ga-method').focus();
  }
}
function close() {
  openSequence++;
  q('ga-device-secret').value = '';
  cancelDevice();
  generation++;
  verifying = false;
  nonce = '';
  window.google?.accounts?.id?.cancel();
  dialog.close();
  render();
}
dialog.addEventListener('close', () => {
  const origin = accountOrigin;
  accountOrigin = null;
  const canRestoreOrigin =
    origin?.isConnected &&
    !origin.matches(':disabled') &&
    origin.getClientRects().length &&
    !origin.closest('[inert]');
  const target = canRestoreOrigin
    ? origin
    : document.querySelector('#gd-account');
  const topDialog = [...document.querySelectorAll('dialog[open]')].at(-1);
  if (
    target?.isConnected &&
    !target.matches(':disabled') &&
    target.getClientRects().length &&
    (!topDialog || topDialog.contains(target))
  ) {
    target.focus({ preventScroll: true });
  }
});

q('ga-close').onclick = close;
dialog.addEventListener('cancel', (event) => {
  event.preventDefault();
  close();
});
q('ga-save').onclick = async () => {
  try {
    const next = valid(q('ga-client-id').value.trim());
    let config = {};
    try {
      config = JSON.parse(localStorage.getItem(KEY) || '{}');
    } catch {}
    try {
      localStorage.setItem(KEY, JSON.stringify({ ...config, clientId: next }));
      configStorageUnavailable = false;
      updateConfigNote();
    } catch {
      configStorageUnavailable = true;
      throw Error(
        localizedText(
          'Browser storage is unavailable. The Google client ID could not be saved.',
        ),
      );
    }
    if (clientId !== next) clearAccount('Google sign-in configuration changed.', false);
    clientId = next;
    await initialize();
  } catch (error) {
    status(errorMessage(error), true);
  }
};
q('ga-one-tap').onclick = () => {
  try {
    if (!window.google?.accounts?.id) throw Error('Wait for Google sign-in to load.');
    status('Google may show One Tap. If your browser suppresses it, use the sign-in button.');
    google.accounts.id.prompt((notification) => {
      if (!dialog.open) return;
      if (notification.isNotDisplayed?.() || notification.isSkippedMoment?.()) {
        status('One Tap is unavailable or was dismissed. Use the Sign in with Google button instead.');
      }
    });
  } catch (error) {
    status(errorMessage(error), true);
  }
};
q('ga-sign-out').onclick = () => clearAccount();
q('ga-drive').onclick = async () => {
  try {
    close();
    await (await SuiteDiskUI.googleDrive()).open();
  } catch (error) {
    await open();
    status(errorMessage(error), true);
  }
};
async function deviceAPI(data) {
  let response;
  try {
    response = await fetch('/api/google/device', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Architex-Request': '1' },
      body: JSON.stringify(data),
      credentials: 'same-origin',
      redirect: 'error',
    });
  } catch {
    throw Error(
      'Could not reach the suite server. Start server/server.py to use device-code sign-in, then try again.',
    );
  }
  let value;
  try {
    value = await response.json();
  } catch {
    throw Error('Start or update the suite server to use device-code sign-in.');
  }
  if (!response.ok) throw Error(value.error || 'Device authorization failed.');
  return value;
}

function cancelDevice() {
  clearTimeout(deviceTimer);
  deviceTimer = null;
  const id = deviceSession;
  deviceSession = null;
  q('ga-device-code').hidden = true;
  q('ga-device-start').disabled = false;
  q('ga-device-start').hidden = false;
  if (id) deviceAPI({ op: 'cancel', session: id }).catch(() => {});
}

async function deviceSettings() {
  const own = generation;
  status('Loading device sign-in setup…');
  try {
    const value = await deviceAPI({ op: 'status' });
    if (own !== generation || !dialog.open || method !== 'device') return;
    q('ga-device-client').value = value.clientId || '';
    q('ga-device-secret').value = '';
    q('ga-device-config-status').textContent = value.hasSecret
      ? 'Device client secret is saved on this server.'
      : 'No device client secret saved.';
    q('ga-device-settings').open = !value.configured;
    q('ga-device-start').disabled = !value.configured;
    status(
      value.configured
        ? 'Device setup ready. Request a code to sign in.'
        : 'Configure a TVs and Limited Input devices OAuth client to use device-code sign-in.',
    );
  } catch (error) {
    if (own === generation) status(errorMessage(error), true);
  }
}

function scheduleDevice(own, delay) {
  clearTimeout(deviceTimer);
  deviceTimer = setTimeout(
    () => pollDevice(own),
    Math.max(0, Math.min(delay * 1000, deviceDeadline - Date.now())),
  );
}

async function pollDevice(own) {
  if (own !== generation || !dialog.open || !deviceSession) return;
  if (Date.now() >= deviceDeadline) {
    cancelDevice();
    q('ga-device-start').focus();
    status('Device code expired. Request a new code.', true);
    return;
  }

  const id = deviceSession;
  try {
    const value = await deviceAPI({ op: 'poll', session: id });
    if (own !== generation || deviceSession !== id || !dialog.open) return;
    if (value.state === 'complete') {
      const account = value.profile;
      if (
        account?.verified !== true ||
        account.method !== 'device' ||
        typeof account.sub !== 'string' ||
        typeof account.name !== 'string' ||
        typeof account.email !== 'string' ||
        !Number.isFinite(account.expiresAt) ||
        account.expiresAt <= Date.now()
      ) {
        throw Error('Invalid device account confirmation.');
      }
      deviceSession = null;
      clearTimeout(deviceTimer);
      deviceTimer = null;
      profile = { ...account };
      clearTimeout(expiryTimer);
      expiryTimer = setTimeout(
        () => clearAccount('Your device sign-in expired. Request a new code.'),
        Math.min(2147483647, account.expiresAt - Date.now()),
      );
      q('ga-device-code').hidden = true;
      q('ga-device-start').disabled = false;
      q('ga-device-start').hidden = false;
      render();
      focusAccountControl();
      status('Signed in through Google device authorization. Drive access remains a separate browser permission.');
      window.dispatchEvent(
        new CustomEvent('suite-google-account-change', {
          detail: { ...profile },
        }),
      );
      return;
    }
    if (value.state !== 'pending') {
      cancelDevice();
      q('ga-device-start').focus();
      status(value.message || 'Device authorization stopped. Request a new code.', true);
      return;
    }

    deviceInterval = Math.max(1, Number(value.interval) || 5);
    q('ga-device-progress').textContent =
      'Waiting for Google approval · ' +
      Math.max(0, Math.ceil((deviceDeadline - Date.now()) / 1000)) +
      ' seconds remaining. Checking every ' +
      deviceInterval +
      ' seconds.';
    scheduleDevice(own, deviceInterval);
  } catch (error) {
    if (own !== generation || deviceSession !== id) return;
    status(errorMessage(error) + ' Local work is unchanged. Retrying while the code remains valid.', true);
    scheduleDevice(own, Math.max(5, deviceInterval));
  }
}
q('ga-method').onchange = async () => {
  openSequence++;
  cancelDevice();
  generation++;
  verifying = false;
  nonce = '';
  window.google?.accounts?.id?.cancel();
  method = q('ga-method').value;
  try {
    localStorage.setItem('suite-google-signin-method', method);
    methodStorageUnavailable = false;
    q('ga-method-status').textContent = '';
  } catch {
    methodStorageUnavailable = true;
    q('ga-method-status').textContent = localizedText(
      'This sign-in method applies on this page, but browser storage could not save it.',
    );
  }
  render();
  try {
    if (method === 'device') await deviceSettings();
    else await initialize();
  } catch (error) {
    status(errorMessage(error), true);
  }
};
q('ga-device-save').onclick = async () => {
  const own = ++generation;
  q('ga-device-save').disabled = true;
  try {
    cancelDevice();
    await deviceAPI({
      op: 'configure',
      clientId: q('ga-device-client').value.trim(),
      clientSecret: q('ga-device-secret').value,
    });
    q('ga-device-secret').value = '';
    if (own === generation) {
      await deviceSettings();
      status('Device setup saved privately on the server. Request a Google sign-in code.');
    }
  } catch (error) {
    if (own === generation) status(errorMessage(error), true);
  } finally {
    q('ga-device-save').disabled = false;
  }
};
q('ga-device-start').onclick = async () => {
  cancelDevice();
  const own = ++generation;
  let issuedSession = '';
  q('ga-device-start').disabled = true;
  status('Requesting a sign-in code from Google…');
  try {
    const value = await deviceAPI({ op: 'start' });
    issuedSession = typeof value?.session === 'string' ? value.session : '';
    if (own !== generation || !dialog.open || method !== 'device') {
      if (issuedSession) {
        deviceAPI({ op: 'cancel', session: issuedSession }).catch(() => {});
        issuedSession = '';
      }
      return;
    }
    const url = new URL(value.verificationUrl);
    if (
      url.protocol !== 'https:' ||
      !['google.com', 'www.google.com', 'accounts.google.com'].includes(url.hostname) ||
      url.username ||
      url.password ||
      url.port
    ) {
      throw Error('Unexpected Google verification address.');
    }
    if (
      !issuedSession ||
      typeof value.userCode !== 'string' ||
      !Number.isFinite(value.expiresIn) ||
      value.expiresIn <= 0
    ) {
      throw Error('Invalid Google device code.');
    }
    deviceSession = issuedSession;
    issuedSession = '';
    deviceDeadline = Date.now() + value.expiresIn * 1000;
    deviceInterval = Math.max(1, Number(value.interval) || 5);
    q('ga-user-code').textContent = value.userCode;
    q('ga-verification-url').href = url.href;
    q('ga-device-code').hidden = false;
    q('ga-device-start').hidden = true;
    q('ga-device-settings').open = false;
    q('ga-user-code').focus({ preventScroll: true });
    q('ga-device-progress').textContent =
      'Waiting for approval. Code expires in ' + value.expiresIn + ' seconds.';
    status('Open Google’s verification page and enter the displayed code.');
    scheduleDevice(own, deviceInterval);
  } catch (error) {
    if (issuedSession) deviceAPI({ op: 'cancel', session: issuedSession }).catch(() => {});
    if (own === generation) {
      q('ga-device-start').disabled = false;
      q('ga-device-start').hidden = false;
      status(errorMessage(error), true);
    }
  }
};
q('ga-device-cancel').onclick = () => {
  cancelDevice();
  generation++;
  q('ga-device-start').focus();
  status('Device sign-in cancelled. You can request a new code.');
};
q('ga-copy-code').onclick = async () => {
  try {
    await navigator.clipboard.writeText(q('ga-user-code').textContent);
    status('Code copied. Open Google to continue.');
  } catch {
    const range = document.createRange();
    range.selectNodeContents(q('ga-user-code'));
    const selected = window.getSelection();
    selected.removeAllRanges();
    selected.addRange(range);
    status('Select and copy the code, then open Google.');
  }
};
window.SuiteGoogleIdentity = {
  open,
  loadGIS,
  getProfile: () =>
    profile && profile.expiresAt > Date.now() ? { ...profile } : null,
  signOut: clearAccount,
};
})();
