const path = require('path');
const { tests } = require('@iobroker/testing');

// Run integration tests - See https://github.com/ioBroker/testing for a detailed explanation and further options
// Immer gegen die stabile js-controller-Version testen (die Vorgabe "dev" wäre eine Entwicklerversion), siehe STATUS.md.
tests.integration(path.join(__dirname, '..'), { controllerVersion: 'latest' });
