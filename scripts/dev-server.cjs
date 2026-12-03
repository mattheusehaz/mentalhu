'use strict';

// Preview runners pass a port to npm run dev; production still uses npm start.
const args = process.argv.slice(2);
const portIndex = args.indexOf('--port');
const portValue = portIndex >= 0 ? args[portIndex + 1] : args.find(arg => arg.startsWith('--port='))?.slice(7);
if (portValue !== undefined) {
  if (!/^\d+$/.test(portValue) || Number(portValue) < 1 || Number(portValue) > 65535) {
    throw new Error('A development port between 1 and 65535 is required.');
  }
  process.env.PORT = portValue;
}
require('../server.js');
