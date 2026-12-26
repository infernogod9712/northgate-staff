// Checks for bc!defcon (handlers/defcon.js). Run with npm run check.
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.NGS_DEFCON_FILE = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ngs-defcon-')), 'defcon.json');
const defcon = require('../handlers/defcon');

let failed = 0;
function check(label, fn) {
  try {
    fn();
    console.log(`  ok    ${label}`);
  } catch (error) {
    failed++;
    console.log(`  FAIL  ${label}: ${error.message}`);
  }
}
const same = (a, b) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`); };

check('a bc!defcon line is read: level or off, plus the time', () => {
  same(defcon.parseDefconLine('3 1767000000000'), { level: 3, at: 1767000000000 });
  same(defcon.parseDefconLine('off 1767000000001'), { level: null, at: 1767000000001 });
  same(Boolean(defcon.parseDefconLine('9 1767000000000').error), true);
  same(Boolean(defcon.parseDefconLine('3').error), true);
});

check('nothing is paused before any bc!defcon', () => same(defcon.pausedLevel(), null));

check('DEFCON 3 or stronger pauses commands, weaker levels and off do not', () => {
  defcon.applyDefcon({ level: 5, at: 10 });
  same(defcon.pausedLevel(), null);
  defcon.applyDefcon({ level: 2, at: 20 });
  same(defcon.pausedLevel(), 2);
  defcon.applyDefcon({ level: null, at: 30 });
  same(defcon.pausedLevel(), null);
});

check('an older line (replayed on startup) never undoes a newer one', () => {
  defcon.applyDefcon({ level: 1, at: 40 });
  same(defcon.applyDefcon({ level: null, at: 35 }), false);
  same(defcon.pausedLevel(), 1);
});

console.log(failed ? `\n  ${failed} DEFCON CHECK(S) FAILED` : '\n  ALL DEFCON CHECKS PASSED');
process.exitCode = failed ? 1 : 0;
