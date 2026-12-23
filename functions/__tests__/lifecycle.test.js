/** @jest-environment node */
const http = require('http');
const https = require('https');
const { EventEmitter } = require('events');

// functions/ has its own install, which the root test run does not perform.
jest.mock(
  'firebase-functions/v1',
  () => ({ https: { onRequest: handler => handler } }),
  { virtual: true },
);

const fakeRequest = () =>
  Object.assign(new EventEmitter(), { write() {}, end() {}, abort() {}, setTimeout() {} });

const call = (handler, body) => {
  const response = { status: jest.fn(() => response), send: jest.fn(() => response) };
  handler({ body }, response);
  return response;
};

describe('Connect lifecycle endpoints', () => {
  let outbound;

  beforeEach(() => {
    // Stubbed, so a regression is reported without sending anything.
    outbound = [http, https].map(m => jest.spyOn(m, 'request').mockImplementation(fakeRequest));
    jest.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => jest.restoreAllMocks());

  ['installedEndpoint', 'uninstalledEndpoint'].forEach((name) => {
    [
      ['a Connect payload', { baseUrl: 'https://example.atlassian.net/wiki' }],
      ['an empty payload', {}],
    ].forEach(([label, body]) => {
      it(`${name} answers 200 OK to ${label} and sends nothing out`, async () => {
        const response = call(require('../index')[name], body);
        await new Promise(resolve => setTimeout(resolve, 20));

        expect(response.status).toHaveBeenCalledWith(200);
        expect(response.send).toHaveBeenCalledWith('OK');
        outbound.forEach(request => expect(request).not.toHaveBeenCalled());
      });
    });
  });
});
