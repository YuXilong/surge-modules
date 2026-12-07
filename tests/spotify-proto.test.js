// Run: node tests/spotify-proto.test.js
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require.resolve('../js/spotify-proto.js'), 'utf8');
const moduleText = fs.readFileSync(require.resolve('../Spotify.module'), 'utf8');
const schema = vm.runInNewContext(
  source.split('\n').slice(0, 2).join('\n') + '; protobuf.Root.fromJSON(spotifyJson)',
  { Uint8Array, Buffer },
);
const attributes = {
  type: { stringValue: 'free' },
  catalogue: { stringValue: 'free' },
  ads: { boolValue: true },
  'player-license': { stringValue: 'on-demand' },
  'future-server-attribute': { stringValue: 'keep' },
};
const nebulaPath = '/nebula/v1/configuration/attributes';
const scriptPattern = new RegExp(moduleText.split('\n').find(line => line.startsWith('spotify-proto =')).match(/pattern=(.*?),requires-body/)[1]);
const headerPattern = new RegExp(moduleText.split('\n').find(line => line.startsWith('http-request ')).split(' ')[1]);
for (const host of ['spclient.wg.spotify.com', 'guc3-spclient.spotify.com:443']) {
  const url = 'https://' + host + nebulaPath + '?v=1';
  assert(scriptPattern.test(url), 'new account response must reach the script');
  assert(headerPattern.test(url), 'account refresh must remove the conditional cache header');
}
for (const url of [
  'https://spclient.wg.spotify.com/nebula/v1/configuration/attributes-other',
  'https://guc3-spclient.spotify.com.example.org' + nebulaPath,
  'https://guc3-spclient.spotify.com/storage-resolve/v2/files/audio',
]) assert(!scriptPattern.test(url), url);

const adRules = moduleText.split('[URL Rewrite]')[1].split('[Header Rewrite]')[0]
  .split('\n').filter(line => line.endsWith(' _ reject'))
  .map(line => new RegExp(line.split(' ')[0]));
for (const host of ['spclient.wg.spotify.com', 'guc3-spclient.spotify.com']) {
  for (const endpoint of ['/ad-logic/prefetch', '/ads/v3/ads?slots=preroll', '/ads/v3/ads?slots=marquee']) {
    assert(adRules.some(rule => rule.test('https://' + host + endpoint)), 'captured iOS ad request: ' + host + endpoint);
  }
  for (const endpoint of ['/extended-metadata/v0/extended-metadata', '/collection/v2/delta', '/playplay/v1/key/example', nebulaPath, '/ads/v3/ads-other']) {
    assert(!adRules.some(rule => rule.test('https://' + host + endpoint)), 'business endpoint: ' + host + endpoint);
  }
}

const cases = [
  ['GET', nebulaPath, 'AccountAttributesResponse', { accountAttributes: attributes }, result => result.accountAttributes],
  ['POST', '/user-customization-service/v1/customize', 'UcsResponseWrapper', { success: { accountAttributesSuccess: { accountAttributes: attributes } } }, result => result.success.accountAttributesSuccess.accountAttributes],
  ['POST', '/bootstrap/v1/bootstrap', 'BootstrapResponse', { ucsResponseV0: { success: { customization: { success: { accountAttributesSuccess: { accountAttributes: attributes } } } } } }, result => result.ucsResponseV0.success.customization.success.accountAttributesSuccess.accountAttributes],
];
for (const [method, path, typeName, message, readAttributes] of cases) {
  const url = 'https://spclient.wg.spotify.com' + path;
  assert(scriptPattern.test(url));
  const type = schema.lookupType(typeName);
  const calls = [];
  vm.runInNewContext(source, {
    Uint8Array, Buffer,
    $request: { url, method },
    $response: { status: 200, body: type.encode(message).finish() },
    $done: result => calls.push(result),
    $notification: { post() { assert.fail('unexpected route'); } },
    console: { log() {} },
  });
  assert.equal(calls.length, 1);
  const output = readAttributes(type.decode(calls[0].body));
  assert.equal(output.type.stringValue, 'premium');
  assert.equal(output.catalogue.stringValue, 'premium');
  assert.equal(output.ads.boolValue, false);
  assert.equal(output['future-server-attribute'].stringValue, 'keep');
}
console.log('PASS: Nebula GET routing, cache headers, account rewrite, legacy formats and captured iOS ad URLs');
