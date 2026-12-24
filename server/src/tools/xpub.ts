/**
 * Prints the PUBLIC extended key (xpub) for the deposit addresses, for the live server's BSC_MASTER_XPUB.
 * Run on your own computer, where the seed lives - never on Render:
 *
 *   cd server
 *   $env:BSC_MASTER_SEED = "word1 word2 ... word12"     # PowerShell
 *   npm run xpub
 *
 * The xpub can derive every deposit address but cannot sign or spend. It is still private-ish (it links all
 * deposit addresses together), so keep it in Render's env vars, not in git.
 */
import { deriveBscAddress, deriveWallet, xpubFromSeed } from '../crypto/bsc';

const xpub = xpubFromSeed();
console.log('BSC_MASTER_XPUB =', xpub);
console.log('\nCheck: these must match (address #1 from the seed vs from the xpub):');
const fromSeed = deriveWallet(1).address;
process.env.BSC_MASTER_XPUB = xpub;
console.log(' seed :', fromSeed);
console.log(' xpub :', deriveBscAddress(1));
