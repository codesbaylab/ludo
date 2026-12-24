// Must be imported before anything that loads ../supabase: swaps @supabase/supabase-js for an in-memory fake that
// records every settle_match call, so the rooms' real money math runs end to end without a database.
process.env.SUPABASE_URL = 'http://fake'; process.env.SUPABASE_SERVICE_ROLE_KEY = 'fake';
export const settlements: any[] = []; export const inserts: any[] = [];
const q = (table: string) => { const chain: any = { _t: table, insert(rows: any) { inserts.push({ table, rows }); return chain; }, select() { return chain; }, update() { return chain; }, eq() { return chain; },
  single() { return Promise.resolve({ data: { id: 'm' + inserts.length, is_banned: false, is_pro: true, display_name: null, fee_rate: 0.1 }, error: null }); },
  maybeSingle() { return chain.single(); }, then(res: any) { return Promise.resolve({ data: [], error: null }).then(res); } }; return chain; };
const fake = { from: q, rpc: (name: string, args: any) => { if (name === 'settle_match') settlements.push(args); return Promise.resolve({ data: true, error: null }); }, auth: { getUser: () => Promise.resolve({ data: { user: { id: 'u' } }, error: null }) } };
const path = require.resolve('@supabase/supabase-js');
require.cache[path] = { id: path, filename: path, loaded: true, exports: { createClient: () => fake } } as any;
