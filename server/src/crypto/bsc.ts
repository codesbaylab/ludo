import { HDNodeVoidWallet, HDNodeWallet, JsonRpcProvider, Mnemonic, getAddress } from 'ethers';

// BNB Smart Chain (BEP20) USDT is the only accepted deposit/withdrawal coin. Any transfer from another token contract is
// ignored, however convincing its name looks. USDT on BSC has 18 decimals (not 6 like on Solana/Tron).
// BSC_USDT_OVERRIDE / BSC_RPC_URL exist only to rehearse on testnet.
export const USDT_CONTRACT = (process.env.BSC_USDT_OVERRIDE?.trim() || '0x55d398326f99059fF775485246999027B3197955').toLowerCase();
export const USDT_DECIMALS = 18;
export const TRANSFER_TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';

// The public node is rate-limited; set BSC_RPC_URL to a provider URL (Ankr, QuickNode, NodeReal...) in production.
export const BSC_RPC_URL = process.env.BSC_RPC_URL?.trim() || 'https://bsc-dataseed.bnbchain.org';

let provider: JsonRpcProvider | null = null;
export function getProvider(): JsonRpcProvider {
  return (provider ??= new JsonRpcProvider(BSC_RPC_URL, undefined, { staticNetwork: true }));
}

// m/44'/60'/0'/0/{index}. One address per user, index assigned once via next_crypto_deposit_index() and never reused.
// Index 0 = the gas wallet (holds BNB to pay for sweeps).
export const ACCOUNT_PATH = "m/44'/60'/0'/0";
function derivationPath(index: number): string {
  return `${ACCOUNT_PATH}/${index}`;
}

// The live game server only needs to know deposit ADDRESSES, never keys. So it is given BSC_MASTER_XPUB: the public
// extended key of ACCOUNT_PATH, which can derive every address but cannot sign or spend anything. The seed itself
// (BSC_MASTER_SEED) belongs only on the computer that runs the sweep tool. Print the xpub from a seed with
// `npm run xpub` (on that computer).
function getMasterXpub(): string | null {
  const x = (process.env.BSC_MASTER_XPUB || '').trim();
  return x || null;
}

// The ONLY place the master seed is read. Never logged or stored; every key is re-derivable from seed + index.
// BSC_MASTER_SEED is preferred; SOLANA_MASTER_SEED / TRON_MASTER_SEED are accepted so an existing phrase keeps working.
function getMasterMnemonic(): string | null {
  const m = (process.env.BSC_MASTER_SEED || process.env.SOLANA_MASTER_SEED || process.env.TRON_MASTER_SEED || '').trim();
  return m || null;
}

/** True when this process can derive deposit addresses (xpub on the server, or the seed on the sweep computer). */
export function cryptoDepositsEnabled(): boolean {
  return getMasterXpub() !== null || getMasterMnemonic() !== null;
}

/** True when the full seed is present in this process (needed only by the sweep tool). */
export function seedAvailable(): boolean {
  return getMasterMnemonic() !== null;
}

let accountNode: HDNodeVoidWallet | null = null;
function getAccountNode(): HDNodeVoidWallet {
  if (accountNode) return accountNode;
  const xpub = getMasterXpub();
  if (xpub) {
    const node = HDNodeWallet.fromExtendedKey(xpub);
    if (node instanceof HDNodeWallet) throw new Error('BSC_MASTER_XPUB holds a PRIVATE extended key (xprv). Give the server the public xpub only.');
    accountNode = node;
  } else {
    const mnemonic = getMasterMnemonic();
    if (!mnemonic) throw new Error('Neither BSC_MASTER_XPUB nor BSC_MASTER_SEED is set: crypto deposits are disabled');
    accountNode = HDNodeWallet.fromPhrase(mnemonic, undefined, ACCOUNT_PATH).neuter();
  }
  return accountNode;
}

/** The account xpub for a seed (for `npm run xpub`). */
export function xpubFromSeed(): string {
  const mnemonic = getMasterMnemonic();
  if (!mnemonic) throw new Error('BSC_MASTER_SEED is not set in this terminal.');
  return HDNodeWallet.fromPhrase(mnemonic, undefined, ACCOUNT_PATH).neuter().extendedKey;
}

// Private key for one address. Sweep tool only: needs the seed, which the live server should not have.
export function deriveWallet(index: number): HDNodeWallet {
  const mnemonic = getMasterMnemonic();
  if (!mnemonic) throw new Error('BSC_MASTER_SEED is not set: signing keys are only available where the seed is (the sweep computer)');
  return HDNodeWallet.fromMnemonic(Mnemonic.fromPhrase(mnemonic), derivationPath(index));
}

// Public address only. Uses the xpub when set, so the live server never needs the seed.
export function deriveBscAddress(index: number): string {
  return getAccountNode().deriveChild(index).address; // EIP-55 checksummed
}

export const isBscAddress = (a: string) => /^0x[0-9a-fA-F]{40}$/.test(a);
export const checksum = (a: string) => getAddress(a);
