(function () {
  'use strict';

  const box = document.createElement('section');
  box.id = 'image-provider-settings';
  box.style.margin = '24px 0';
  box.innerHTML = [
    '<hr>',
    '<h2>photiX image provider</h2>',
    '<p>Separate from text chat. Configure an OpenAI Images-compatible endpoint and image model supporting PNG base64 results and multipart image edits. Generative fill, expand and reference images require model support.</p>',
    '<form id="ip-form">',
    '<div class="fields">',
    '<label>Generation endpoint<input id="ip-generationEndpoint" type="url" value="https://api.openai.com/v1/images/generations" required></label>',
    '<label>Image edit endpoint<input id="ip-editEndpoint" type="url" value="https://api.openai.com/v1/images/edits" required></label>',
    '<label>Image model<input id="ip-model" value="gpt-image-1" required></label>',
    '<label>Image API key<input id="ip-key" type="password" autocomplete="new-password" placeholder="Leave blank to retain stored key"></label>',
    '<label><span>Clear stored image key</span><input id="ip-clear" type="checkbox"></label>',
    '</div>',
    '<button id="ip-save" class="primary" type="submit">Save image provider</button>',
    '</form>',
    '<button id="ip-reload" type="button">Reload image settings</button>',
    '<button id="ip-export" type="button">Export image settings (without key)</button>',
    '<button id="ip-import" type="button">Import image settings</button>',
    '<input id="ip-file" type="file" accept=".json,application/json" hidden>',
    '<p id="ip-dirty" role="status" aria-live="polite"></p>',
    '<p id="ip-status" role="status" aria-live="polite"></p>',
  ].join('');
  document.querySelector('main').append(box);

  const q = (id) => box.querySelector('#ip-' + id);
  function setStatus(message, isError = false) {
    const output = q('status');
    output.classList.toggle('image-provider-error', isError);
    output.setAttribute('role', isError ? 'alert' : 'status');
    output.setAttribute('aria-live', isError ? 'assertive' : 'polite');
    output.textContent = message;
  }
  const fieldNames = ['generationEndpoint', 'editEndpoint', 'model', 'key', 'clear'];
  let baseline = '';
  let busy = false;
  let loaded = false;

  function snapshot() {
    return JSON.stringify(fieldNames.map((name) => {
      const field = q(name);
      return [name, field.type === 'checkbox' ? field.checked : field.value];
    }));
  }

  function hasUnsavedChanges() {
    return loaded && snapshot() !== baseline;
  }

  function updateDirtyState() {
    q('dirty').textContent = !loaded
      ? 'Image settings have not loaded. Retry before editing, or use Import to replace the saved settings.'
      : hasUnsavedChanges()
        ? 'Unsaved changes. Save image provider to apply them.'
        : 'All image provider settings are saved.';
  }

  function syncFormAvailability() {
    for (const control of q('form').querySelectorAll('button, input')) {
      control.disabled = busy || !loaded;
    }
  }

  window.addEventListener('beforeunload', (event) => {
    if (!hasUnsavedChanges()) return;
    event.preventDefault();
    event.returnValue = '';
  });

  async function api(data) {
    let response;
    try {
      response = await fetch('/api/admin/images', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Architex-Admin': '1',
        },
        body: JSON.stringify(data),
      });
    } catch {
      throw new Error('Could not reach the relay. Check the connection and try again.');
    }
    let result;
    try {
      result = await response.json();
    } catch {
      throw new Error('The relay returned an invalid image-settings response.');
    }
    if (!result || typeof result !== 'object' || Array.isArray(result))
      throw new Error('The relay returned an invalid image-settings response.');
    if (!response.ok) throw new Error(result.error || 'Image provider request failed.');
    return result;
  }

  function show(config) {
    for (const key of ['generationEndpoint', 'editEndpoint', 'model'])
      q(key).value = config[key];
    q('key').value = '';
    q('clear').checked = false;
    q('key').placeholder = config.hasApiKey
      ? 'Leave blank to retain the stored key'
      : 'Enter a key only if this endpoint requires one';
    loaded = true;
    baseline = snapshot();
    syncFormAvailability();
    updateDirtyState();
    setStatus(config.hasApiKey
      ? 'An image API key is stored on the relay and is never sent to this page.'
      : 'No image key stored. Enter one, or use an unauthenticated local image gateway.');
  }

  async function run(fn, returnFocus = document.activeElement) {
    if (busy) return;
    busy = true;
    box.setAttribute('aria-busy', 'true');
    setStatus('Working…');
    const controls = [...box.querySelectorAll('button, input')];
    const previousDisabled = controls.map((control) => control.disabled);
    controls.forEach((control) => { control.disabled = true; });
    try {
      await fn();
    } catch (error) {
      setStatus(error?.message || 'Image provider request failed.', true);
    } finally {
      controls.forEach((control, index) => {
        if (control.isConnected) control.disabled = previousDisabled[index];
      });
      busy = false;
      box.removeAttribute('aria-busy');
      syncFormAvailability();
      const active = document.activeElement;
      if (active === document.body || active === returnFocus || active === q('file')) {
        const target = returnFocus === q('file') ? q('import') : returnFocus;
        if (target?.isConnected && !target.disabled && target.getClientRects().length > 0) {
          target.focus({ preventScroll: true });
        }
      }
    }
  }

  function fields() {
    return Object.fromEntries(
      ['generationEndpoint', 'editEndpoint', 'model']
        .map((key) => [key, q(key).value.trim()]),
    );
  }

  for (const name of fieldNames) {
    q(name).addEventListener('input', updateDirtyState);
    q(name).addEventListener('change', updateDirtyState);
  }
  q('key').addEventListener('input', () => {
    if (q('key').value) q('clear').checked = false;
  });
  q('clear').addEventListener('change', () => {
    if (q('clear').checked) q('key').value = '';
  });

  q('form').onsubmit = (event) => {
    event.preventDefault();
    if (!loaded) {
      setStatus('Load image settings before saving.', true);
      return;
    }
    const invalid = ['generationEndpoint', 'editEndpoint', 'model']
      .map((name) => q(name))
      .find((field) => !field.checkValidity());
    if (invalid) {
      invalid.reportValidity();
      return;
    }

    run(async () => {
      const value = fields();
      if (q('clear').checked) value.apiKey = '';
      else if (q('key').value) value.apiKey = q('key').value;
      show(await api(value));
      setStatus('Image provider saved on the relay.');
    });
  };

  q('reload').onclick = () => {
    if (hasUnsavedChanges() && !window.confirm('Discard unsaved image provider changes and reload the saved settings?')) return;
    run(async () => show(await api({action: 'read'})));
  };

  q('export').onclick = () => run(async () => {
    const data = await api({action: 'read'});
    const url = URL.createObjectURL(new Blob(
      [JSON.stringify(data, null, 2)],
      {type: 'application/json'},
    ));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'photix-image-provider.json';
    const destination = window.SuiteDiskUI?.getDestination?.() || 'computer';
    try {
      const prepared = window.SuiteDiskUI
        ? await SuiteDiskUI.download(link)
        : (link.click(), true);
      if (prepared === false)
        throw new Error('Could not prepare this export. Check the Virtual disk status and retry.');
      setStatus(destination === 'disk'
        ? 'Saved image settings prepared for Virtual disk without credentials. Unsaved form edits are not included.'
        : 'Saved image settings download started without credentials. Unsaved form edits are not included.');
    } finally {
      setTimeout(() => URL.revokeObjectURL(url), 30000);
    }
  });

  q('import').onclick = () => q('file').click();
  q('file').addEventListener('cancel', () => {
    setStatus('Image settings import canceled. The saved configuration is unchanged.');
    q('import').focus({ preventScroll: true });
  });
  q('file').onchange = async () => {
    const file = q('file').files[0];
    if (!file) {
      setStatus('Image settings import canceled. The saved configuration is unchanged.');
      q('import').focus({ preventScroll: true });
      return;
    }
    try {
      const draftWarning = hasUnsavedChanges()
        ? ' Unsaved form edits will also be discarded.'
        : '';
      if (!window.confirm(
        'Import these settings and replace the saved image provider configuration?' + draftWarning,
      )) {
        setStatus('Image settings import canceled. The saved configuration and form edits are unchanged.');
        q('import').focus({ preventScroll: true });
        return;
      }
      await run(async () => {
        if (file.size > 100000) throw new Error('Image settings files must be smaller than 100 KB.');
        let data;
        try {
          data = JSON.parse(await file.text());
        } catch {
          throw new Error('Image settings files must contain valid JSON.');
        }
        if (!data || typeof data !== 'object' || Array.isArray(data))
          throw new Error('Image settings must contain a JSON object.');
        show(await api(data));
        setStatus('Image provider settings imported and saved on the relay.');
      }, q('import'));
    } catch (error) {
      setStatus(error?.message || 'Image settings could not be imported.', true);
    } finally {
      q('file').value = '';
    }
  };

  syncFormAvailability();
  updateDirtyState();
  run(async () => show(await api({action: 'read'})));
})();
