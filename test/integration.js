const path = require('path');
const { tests } = require('@iobroker/testing');

// Run integration tests - See https://github.com/ioBroker/testing for a detailed explanation and further options
// "dev" (Standard) zog am 30.11.2026 eine fehlerhafte js-controller-8-Beta; mit der stabilen Version testen.
tests.integration(path.join(__dirname, '..'), { controllerVersion: 'latest' });
