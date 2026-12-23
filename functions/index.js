// firebase-functions v7 exports the 2nd-gen API at the root. These three are
// 1st-gen HTTP functions and their URLs are referenced by firebase.json
// rewrites and by the Connect descriptor, so import the v1 API explicitly.
const functions = require('firebase-functions/v1');
const descriptor = require('./atlassian-connect.json');

exports.installedEndpoint = functions.https.onRequest((request, response) => {
  console.log('request.body.baseUrl:', request.body.baseUrl);
  response.status(200).send(`OK`);
});

exports.uninstalledEndpoint = functions.https.onRequest((request, response) => {
  console.log('request.body.baseUrl:', request.body.baseUrl);
  response.status(200).send(`OK`);
});

exports.descriptor = functions.https.onRequest((req, resp) => {
  const url = req.url;
  const basePath = url.substring(0, url.lastIndexOf('/'));
  const self = url.substring(url.lastIndexOf('/'));
  descriptor.baseUrl = `${req.protocol}://${req.hostname}${basePath}`;
  // This is not necessary but works as a defense.
  descriptor.links.self = self;

  resp.json(descriptor);
})
