// Local HTTPS server: phones refuse camera access on plain http:// addresses.
// First run creates a self-signed certificate in .cert/ (needs openssl).
import fs from 'node:fs'; import path from 'node:path'; import os from 'node:os'; import https from 'node:https'; import http from 'node:http';
import { execFileSync } from 'node:child_process';
const here = import.meta.dirname, root = path.join(here, 'src'), dir = path.join(here, '.cert'), port = +(process.env.PORT || 8443);
const ips = Object.values(os.networkInterfaces()).flat().filter((i) => i.family === 'IPv4' && !i.internal).map((i) => i.address);
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };
const app = (req, res) => {
  let p = path.normalize(path.join(root, decodeURIComponent(new URL(req.url, 'http://x').pathname)));
  if (p !== root && !p.startsWith(root + path.sep)) { res.writeHead(403).end(); return; }
  if (fs.existsSync(p) && fs.statSync(p).isDirectory()) p = path.join(p, 'index.html');
  fs.readFile(p, (e, b) => { if (e) res.writeHead(404).end('Not found'); else res.writeHead(200, { 'content-type': types[path.extname(p)] || 'application/octet-stream', 'cache-control': 'no-store' }).end(b); });
};
if (process.argv.includes('--http')) http.createServer(app).listen(port, '127.0.0.1', () => console.log(`http://localhost:${port}`));
else {
  if (!fs.existsSync(path.join(dir, 'key.pem'))) {
    fs.mkdirSync(dir, { recursive: true });
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '825', '-subj', '/CN=vision-wire', '-addext', `subjectAltName=DNS:localhost,IP:127.0.0.1${ips.map((i) => `,IP:${i}`).join('')}`, '-keyout', path.join(dir, 'key.pem'), '-out', path.join(dir, 'cert.pem')], { stdio: 'ignore' });
  }
  https.createServer({ key: fs.readFileSync(path.join(dir, 'key.pem')), cert: fs.readFileSync(path.join(dir, 'cert.pem')) }, app).listen(port, () => {
    console.log(`This computer:  https://localhost:${port}`); ips.forEach((i) => console.log(`Phone (same Wi-Fi):  https://${i}:${port}`));
    console.log('The browser warns about the self-made certificate once: choose Advanced > Proceed.');
  });
}
