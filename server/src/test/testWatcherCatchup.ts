// Audit 2 finding 5: an address created while a long catch-up scan is running must still be matched in the
// chunks read after it (the address list is reloaded for every chunk).
process.env.BSC_MASTER_XPUB = '';
process.env.BSC_LOG_CHUNK = '100';
import { zeroPadValue, Interface, parseUnits } from 'ethers';
import * as bsc from '../crypto/bsc';

const assert = (c: unknown, m: string) => { if (!c) throw new Error('FAIL: ' + m); console.log('ok  ' + m); };
const NEW_ADDR = '0x' + '33'.repeat(20);
const iface = new Interface(['event Transfer(address indexed from, address indexed to, uint256 value)']);

async function main() {
  const { __tickForTests } = await import('../crypto/depositWatcher');
  const provider = bsc.getProvider() as any;
  provider.getBlockNumber = async () => 1000 + 15; // safe head = 1000
  const known: { user_id: string; address: string }[] = [];
  let chunks = 0;
  provider.getLogs = async (f: any) => {
    chunks++;
    // The user's address is created while chunk 2 is being read; their deposit sits in chunk 5 (blocks 401-500).
    if (chunks === 2) known.push({ user_id: 'late-user', address: NEW_ADDR });
    const wanted = (f.topics[2] as string[]).map((t) => t.toLowerCase());
    if (f.fromBlock <= 450 && f.toBlock >= 450 && wanted.includes(zeroPadValue(NEW_ADDR, 32).toLowerCase())) {
      return [{ transactionHash: '0xdep', index: 0, topics: [bsc.TRANSFER_TOPIC, zeroPadValue('0x' + '11'.repeat(20), 32), zeroPadValue(NEW_ADDR, 32)],
        data: iface.encodeEventLog('Transfer', ['0x' + '11'.repeat(20), NEW_ADDR, parseUnits('25', 18)]).data }];
    }
    return [];
  };
  const credits: any[] = [];
  let cursor = 0;
  const db: any = {
    from: (t: string) => {
      const q: any = {
        select: () => q, eq: () => q,
        maybeSingle: async () => ({ data: t === 'chain_cursors' ? { last_block: cursor } : null }),
        upsert: async (row: any) => { if (t === 'chain_cursors') cursor = row.last_block; return { error: null }; },
        then: (res: any) => res({ data: t === 'crypto_deposit_addresses' ? [...known, { user_id: 'old', address: '0x' + '44'.repeat(20) }] : [], error: null }),
      };
      return q;
    },
    rpc: async (_n: string, p: any) => { credits.push(p); return { data: [{ credited: true }], error: null }; },
  };
  await __tickForTests(db);
  assert(chunks >= 5, `scanned in chunks (${chunks})`);
  assert(credits.length === 1 && credits[0].p_user_id === 'late-user' && credits[0].p_amount_usdt === 25, 'deposit to an address created mid-scan is credited');
  assert(cursor === 1000, 'cursor advanced to the safe head');
  console.log('PASS watcher catch-up');
}
main().catch((e) => { console.error(e); process.exit(1); });
