'use strict';

function nameOf(tool) { return typeof tool === 'string' ? tool : tool?.name; }

function selectTaskTools(availableTools, selectedNames) {
  const tools = Array.isArray(availableTools) ? availableTools : [];
  if (selectedNames === undefined || selectedNames === null) return tools;
  if (!Array.isArray(selectedNames) || selectedNames.length > 64
    || selectedNames.some((name) => typeof name !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,99}$/.test(name))) {
    throw Error('Task tool selection is invalid.');
  }
  const available = new Set(tools.map(nameOf).filter((name) => typeof name === 'string'));
  const missing = [...new Set(selectedNames)].filter((name) => !available.has(name));
  if (missing.length) throw Error('Selected task tools are unavailable or disabled in this run: ' + missing.slice(0, 8).join(', '));
  const selected = new Set(selectedNames);
  return tools.filter((tool) => selected.has(nameOf(tool)));
}

module.exports = { selectTaskTools };
