Third-party browser libraries, served from this site instead of a CDN (audit 2, finding 8), so a CDN or a
floating version can't change the code that runs on the wallet and admin pages.

| File | Package | Version |
|------|---------|---------|
| supabase-js.js | @supabase/supabase-js (dist/umd/supabase.js) | 2.121.0 |
| colyseus.js | colyseus.js (dist/colyseus.js) | 0.15.20 |
| qrcode.js | qrcode-generator (qrcode.js) | 1.4.4 |

Each was taken from `npm pack <package>@<version>` (npm checks the registry's integrity hash). To update, repeat with the
new version and replace the file.
