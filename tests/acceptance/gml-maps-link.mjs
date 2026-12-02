// GML-03 / GML-01 helper checks for the owner "View on Google Maps" link.
// Run: node --experimental-strip-types gml-maps-link.mjs   (Node 22.6+)
import { mapsUrlForCapturedLocation as url } from '../../src/field-visit-web/src/mapsLink.ts';

const base = 'https://www.google.com/maps/search/?api=1&query=';
const loc = (status, latitude, longitude) => ({ status, latitude, longitude, accuracyMetres: 7 });
const cases = [
  ['captured valid point', loc('captured', 10.123456, 76.123456), base + '10.123456%2C76.123456'],
  ['negative coordinates', loc('captured', -33.8568, -151.2153), base + '-33.8568%2C-151.2153'],
  ['edge values ±90/±180', loc('captured', -90, 180), base + '-90%2C180'],
  ['zero point', loc('captured', 0, 0), base + '0%2C0'],
  ['unavailable status', loc('unavailable', 10.1, 76.1), null],
  ['null latitude', loc('captured', null, 76.1), null],
  ['null longitude', loc('captured', 10.1, null), null],
  ['NaN', loc('captured', NaN, 76.1), null],
  ['Infinity', loc('captured', 10.1, Infinity), null],
  ['-Infinity', loc('captured', -Infinity, 76.1), null],
  ['latitude > 90', loc('captured', 90.000001, 76.1), null],
  ['longitude < -180', loc('captured', 10.1, -180.5), null],
  ['string numbers', loc('captured', '10.1', '76.1'), null],
  ['missing location', undefined, null],
  ['null location', null, null],
];
let failed = 0;
for (const [name, input, expected] of cases) {
  const actual = url(input);
  const ok = actual === expected;
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `  expected ${expected} got ${actual}`}`);
}
console.log(`\n${cases.length - failed}/${cases.length} passed`);
process.exit(failed ? 1 : 0);