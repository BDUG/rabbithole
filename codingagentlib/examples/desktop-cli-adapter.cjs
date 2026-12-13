'use strict';

// Host simulation only: replace this module with trusted, locally installed OS callbacks.
exports.createDesktopDriver = async ({ sessionId }) => ({
  async capture() {
    return {
      screenId: 'simulated-primary', revision: 'frame-' + Date.now(), width: 1, height: 1,
      mimeType: 'image/png',
      description: 'Simulated one pixel screen; no real desktop is observed.',
      dataBase64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lWQAAAAASUVORK5CYII=',
    };
  },
  async execute({ action }) {
    return { simulated: true, sessionId, actionType: action.type };
  },
});
