// Checks the live-server setup: with only BSC_MASTER_XPUB set, deposit addresses match the seed's, and no key can be derived.
import { HDNodeWallet } from 'ethers';
const SEED = 'test test test test test test test test test test test junk';
const PATH = "m/44'/60'/0'/0";
delete process.env.BSC_MASTER_SEED; delete process.env.SOLANA_MASTER_SEED; delete process.env.TRON_MASTER_SEED;
process.env.BSC_MASTER_XPUB = HDNodeWallet.fromPhrase(SEED, undefined, PATH).neuter().extendedKey;
// eslint-disable-next-line @typescript-eslint/no-var-requires
const bsc = require('../crypto/bsc') as typeof import('../crypto/bsc');

const assert = (c: unknown, m: string) => { if (!c) throw new Error('FAIL: ' + m); console.log('ok  ' + m); };
for (const i of [0, 1, 2, 57]) {
  const expected = HDNodeWallet.fromPhrase(SEED, undefined, `${PATH}/${i}`).address;
  assert(bsc.deriveBscAddress(i) === expected, `xpub address #${i} matches the seed's`);
}
assert(bsc.cryptoDepositsEnabled() && !bsc.seedAvailable(), 'deposits enabled with xpub only, and no seed present');
let threw = false; try { bsc.deriveWallet(1); } catch { threw = true; }
assert(threw, 'no private key can be derived on an xpub-only server');
console.log('PASS xpub checks');
