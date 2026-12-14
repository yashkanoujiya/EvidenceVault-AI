// Create a new development configuration once. Never replace an existing key.
const fs = require('node:fs');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const root = path.resolve(__dirname, '..');
const template = fs.readFileSync(path.join(root, '.env.example'), 'utf8');
const settings = template.replace(/^(JWT_SECRET|JWT_REFRESH_SECRET|JWT_MFA_CHALLENGE_SECRET|ENCRYPTION_KEY)=$/gm,
  (_, name) => name + '=' + randomBytes(32).toString('hex'));
fs.writeFileSync(path.join(root, '.env'), settings, { flag: 'wx', mode: 0o600 });
console.log('Created backend/.env for local development.');
