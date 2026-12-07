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
  'ab-ad-player-targeting': { boolValue: true },
  'ad-session-persistence': { boolValue: true },
  'high-bitrate': { boolValue: false },
  'audio-quality': { stringValue: '0' },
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
assert(moduleText.includes('[Map Local]'), 'ad delivery must return a successful empty pod');
const emptyAdsLine = moduleText.split('[Map Local]')[1].split('[Header Rewrite]')[0]
  .split('\n').find(line => line.startsWith('^'));
const emptyAdsPattern = new RegExp(emptyAdsLine.split(' ')[0]);
assert(emptyAdsLine.includes('status-code=200'));
assert(emptyAdsLine.includes('Content-Type:application/json'));
assert(emptyAdsLine.includes('data-type=base64'));
assert.deepEqual(JSON.parse(Buffer.from(emptyAdsLine.match(/ data="([^"]+)"/)[1], 'base64').toString()), { pod: {} });
for (const host of ['spclient.wg.spotify.com', 'spclient.wg.spotify.com:443', 'guc3-spclient.spotify.com', 'guc3-spclient.spotify.com:443']) {
  for (const endpoint of ['/ad-logic/prefetch', '/ad-logic/v3/config', '/ad-logic/v3/config?version=3']) {
    assert(adRules.some(rule => rule.test('https://' + host + endpoint)), 'captured iOS ad logic request: ' + endpoint);
  }
  for (const endpoint of ['/ads/v3/ads?slots=preroll', '/ads/v3/ads?slots=marquee']) {
    const url = 'https://' + host + endpoint;
    assert(!adRules.some(rule => rule.test(url)), 'ad delivery must return an empty pod instead of reject');
    assert(emptyAdsPattern.test(url), 'captured iOS ad request: ' + url);
  }
  for (const endpoint of ['/extended-metadata/v0/extended-metadata', '/collection/v2/delta', '/playplay/v1/key/example', nebulaPath, '/ads/v3/ads-other', '/ad-logic/v3/config-other', '/ad-logic/v3/config/other']) {
    const url = 'https://' + host + endpoint;
    assert(!adRules.some(rule => rule.test(url)), 'business endpoint: ' + url);
    assert(!emptyAdsPattern.test(url), 'business endpoint: ' + url);
  }
}

for (const accountAttributes of [attributes, {
  ...attributes,
  type: { stringValue: 'premium' },
  catalogue: { stringValue: 'premium' },
  product: { stringValue: 'premium' },
  ads: { boolValue: false },
  'player-license': { stringValue: 'premium' },
  'player-license-v2': { stringValue: 'premium' },
  'ab-ad-player-targeting': { boolValue: false },
  'ad-session-persistence': { boolValue: false },
  'high-bitrate': { boolValue: true },
  'audio-quality': { stringValue: '1' },
}]) {
  const cases = [
    ['GET', nebulaPath, 'AccountAttributesResponse', { accountAttributes }, result => result.accountAttributes],
    ['POST', '/user-customization-service/v1/customize', 'UcsResponseWrapper', { success: { accountAttributesSuccess: { accountAttributes } } }, result => result.success.accountAttributesSuccess.accountAttributes],
    ['POST', '/bootstrap/v1/bootstrap', 'BootstrapResponse', { ucsResponseV0: { success: { customization: { success: { accountAttributesSuccess: { accountAttributes } } } } } }, result => result.ucsResponseV0.success.customization.success.accountAttributesSuccess.accountAttributes],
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
    assert.equal(output.product?.stringValue, 'premium', 'align the product identifier with the account type');
    assert.equal(output.ads.boolValue, false);
    assert.equal(output['player-license'].stringValue, 'premium', 'align the player license with the account type');
    assert.equal(output['player-license-v2']?.stringValue, 'premium', 'align the v2 player license even when absent from the response');
    assert.equal(output['ab-ad-player-targeting'].boolValue, false, 'disable the captured ad targeting state');
    assert.equal(output['ad-session-persistence'].boolValue, false, 'disable the captured persistent ad session state');
    assert.equal(output['high-bitrate'].boolValue, accountAttributes['high-bitrate'].boolValue, 'preserve the server bitrate capability');
    assert.equal(output['audio-quality'].stringValue, accountAttributes['audio-quality'].stringValue, 'preserve the server audio quality capability');
    assert.equal(output['future-server-attribute'].stringValue, 'keep');
  }
}
console.log('PASS: Nebula GET routing, cache headers, account rewrite, playback capabilities, legacy formats and captured iOS ad URLs');
