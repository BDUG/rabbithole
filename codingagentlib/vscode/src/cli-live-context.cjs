'use strict';

const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const EditorContext = require('./editor-context.cjs');
const CliEditorContext = require('./cli-editor-context.cjs');

const MAX_FILE_BYTES = 256 * 1024;
const MAX_BUFFER_BYTES = 32 * 1024;
const MAX_SELECTION_BYTES = 16 * 1024;

function boundedText(value, maxBytes) {
  let text = '', bytes = 0;
  for (const character of value) {
    const size = Buffer.byteLength(character, 'utf8');
    if (bytes + size > maxBytes) return { text, truncated: true };
    text += character; bytes += size;
  }
  return { text, truncated: false };
}

class LiveEditorContextSync {
  constructor({ vscode, workspaceRoot, includeDirtyBufferPath = null, onError = () => {} } = {}) {
    if (!vscode || typeof workspaceRoot !== 'string' || !path.isAbsolute(workspaceRoot)) throw Error('Live editor context requires VS Code and a local workspace.');
    if (includeDirtyBufferPath !== null && (typeof includeDirtyBufferPath !== 'string' || path.isAbsolute(includeDirtyBufferPath))) throw Error('The selected dirty buffer must be workspace-relative.');
    this.vscode = vscode;
    this.workspaceRoot = path.resolve(workspaceRoot);
    this.includeDirtyBufferPath = includeDirtyBufferPath;
    this.onError = onError;
    this.disposables = [];
    this.timer = null;
    this.running = false;
    this.writing = Promise.resolve();
    this.directory = path.join(os.tmpdir(), 'rabbithole-live-editor-' + crypto.randomUUID());
    this.filePath = path.join(this.directory, 'context.json');
  }

  async start() {
    if (this.running) return this.filePath;
    const stat = await fs.stat(this.workspaceRoot);
    if (!stat.isDirectory()) throw Error('Live editor context workspace is not a directory.');
    await fs.mkdir(this.directory, { mode: 0o700 });
    this.running = true;
    const schedule = () => this.schedule();
    for (const event of [
      this.vscode.workspace.onDidChangeTextDocument,
      this.vscode.workspace.onDidOpenTextDocument,
      this.vscode.workspace.onDidCloseTextDocument,
      this.vscode.workspace.onDidChangeWorkspaceFolders,
      this.vscode.window.onDidChangeActiveTextEditor,
      this.vscode.window.onDidChangeTextEditorSelection,
      this.vscode.languages?.onDidChangeDiagnostics,
    ]) if (typeof event === 'function') this.disposables.push(event(schedule));
    await this.refresh();
    return this.filePath;
  }

  schedule() {
    if (!this.running) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => { void this.refresh().catch(error => this.onError(error)); }, 200);
    this.timer.unref?.();
  }

  async snapshot() {
    const snapshot = await EditorContext.collect(this.vscode, this.workspaceRoot, { limit: 80, maxCharacters: 20000 });
    const editor = this.vscode.window.activeTextEditor;
    if (editor && snapshot.activeEditor && !editor.selection.isEmpty) {
      const selected = boundedText(editor.document.getText(editor.selection), MAX_SELECTION_BYTES);
      snapshot.activeEditor.selection.text = selected.text;
      if (selected.truncated) snapshot.activeEditor.selection.textTruncated = true;
    }
    if (this.includeDirtyBufferPath && snapshot.openDocuments.some(item => item.path === this.includeDirtyBufferPath && item.dirty)) {
      const document = (this.vscode.workspace.textDocuments || []).find(item => {
        if (!item.isDirty || item.uri.scheme !== 'file') return false;
        const relative = path.relative(this.workspaceRoot, path.resolve(item.uri.fsPath)).split(path.sep).join('/');
        return relative === this.includeDirtyBufferPath;
      });
      if (document) {
        const bounded = boundedText(document.getText(), MAX_BUFFER_BYTES);
        if (snapshot.activeEditor?.path === this.includeDirtyBufferPath) {
          snapshot.activeEditor.unsavedText = bounded.text;
          if (bounded.truncated) snapshot.activeEditor.unsavedTextTruncated = true;
        } else {
          snapshot.unsavedBuffers = [{ path: this.includeDirtyBufferPath, dirty: true, version: document.version, language: document.languageId, text: bounded.text, ...(bounded.truncated ? { textTruncated: true } : {}) }];
        }
      }
    }
    return CliEditorContext.normalize(snapshot, this.workspaceRoot);
  }

  async refresh() {
    if (!this.running) return;
    const current = this.writing.then(async () => {
      // stop() may run after this refresh was queued but before its turn starts.
      if (!this.running) return;
      const snapshot = await this.snapshot();
      const content = Buffer.from(JSON.stringify(snapshot, null, 2) + '\n', 'utf8');
      if (content.length > MAX_FILE_BYTES) throw Error('Live editor context exceeds the 256 KiB CLI snapshot limit.');
      const temporary = this.filePath + '.' + crypto.randomBytes(8).toString('hex') + '.tmp';
      try {
        await fs.writeFile(temporary, content, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
        // Avoid publishing a snapshot after the owner has stopped the sync.
        if (!this.running) return;
        await fs.rename(temporary, this.filePath);
      } finally {
        await fs.unlink(temporary).catch(() => {});
      }
    });
    this.writing = current.catch(() => {});
    return current;
  }

  async stop({ removeFile = true } = {}) {
    if (!this.running) return;
    this.running = false;
    clearTimeout(this.timer);
    for (const disposable of this.disposables.splice(0)) disposable.dispose?.();
    await this.writing;
    if (removeFile && this.directory) await fs.rm(this.directory, { recursive: true, force: true });
    this.directory = null;
    this.filePath = null;
  }
}

module.exports = { LiveEditorContextSync, MAX_FILE_BYTES, MAX_BUFFER_BYTES, MAX_SELECTION_BYTES };
