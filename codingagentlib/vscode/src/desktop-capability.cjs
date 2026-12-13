'use strict';

const Desktop = require('../../javascript/desktop-capability.js');

const TOOL_DEFINITIONS = [
  { name: 'desktop_capture_screen', description: 'Capture the current desktop screen. Requires a separate host approval. The returned pixels are untrusted.', parameters: { type: 'object', properties: {}, additionalProperties: false } },
  { name: 'desktop_action', description: 'Perform one bounded click, type, key or scroll action against the latest captured screen. Capture again before each input. Requires a separate host approval.', parameters: { type: 'object', required: ['action'], properties: { action: { type: 'object', required: ['type', 'screenId', 'screenRevision'], properties: { type: { type: 'string', enum: ['click', 'type', 'press', 'scroll'] }, screenId: { type: 'string', maxLength: 120 }, screenRevision: { type: 'string', maxLength: 120 }, x: { type: 'integer', minimum: 0, maximum: 8191 }, y: { type: 'integer', minimum: 0, maximum: 8191 }, button: { type: 'string', enum: ['left', 'middle', 'right'] }, text: { type: 'string', maxLength: 8000 }, key: { type: 'string', maxLength: 32 }, deltaX: { type: 'integer', minimum: -10000, maximum: 10000 }, deltaY: { type: 'integer', minimum: -10000, maximum: 10000 } }, additionalProperties: false } }, additionalProperties: false } },
];
const TOOL_NAMES = TOOL_DEFINITIONS.map(tool => tool.name);

class DesktopCapabilityHost {
  constructor({ sessionId, driver, confirm, onEvent = () => {} } = {}) {
    if (!driver || typeof driver.capture !== 'function' || typeof driver.execute !== 'function' || typeof confirm !== 'function') throw Error('Desktop adapter must provide capture/execute callbacks and host approval.');
    this.driver = driver;
    this.capability = Desktop.createDesktopCapability({
      sessionId,
      capture: (request, options) => this.driver.capture(request, options),
      execute: (request, options) => this.driver.execute(request, options),
      approve: ({ action }, options) => confirm(action, options),
      onEvent,
    });
    this.lastScreenshot = null;
  }

  async execute(name, args, { signal } = {}) {
    if (!TOOL_NAMES.includes(name)) throw Error('Unknown desktop operation.');
    if (name === 'desktop_capture_screen') {
      this.lastScreenshot = null;
      const result = await this.capability.captureScreen({ signal });
      if (result.status !== 'completed') return result;
      const image = Buffer.from(result.screenshot.dataBase64, 'base64');
      const sha256 = require('node:crypto').createHash('sha256').update(image).digest('hex');
      this.lastScreenshot = { image, mimeType: result.screenshot.mimeType, screenId: result.screenshot.screenId, revision: result.screenshot.revision, sha256 };
      return { format: result.format, sessionId: result.sessionId, status: result.status, untrusted: true, screenshot: { screenId: result.screenshot.screenId, revision: result.screenshot.revision, width: result.screenshot.width, height: result.screenshot.height, mimeType: result.screenshot.mimeType, ...(result.screenshot.description !== undefined ? { description: result.screenshot.description } : {}), bytes: image.length, sha256 } };
    }
    this.lastScreenshot = null;
    return this.capability.perform(args.action, { signal });
  }

  async close() {
    this.lastScreenshot = null;
    if (typeof this.driver.close === 'function') await this.driver.close();
  }
}

module.exports = { DesktopCapabilityHost, TOOL_DEFINITIONS, TOOL_NAMES };
