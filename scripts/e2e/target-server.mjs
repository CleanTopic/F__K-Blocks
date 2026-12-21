// The page the VPN scenarios fetch through the tunnel. It runs as its own process: the scenario script starts curl
// synchronously and would otherwise block the very server it is waiting for.
// Usage: node target-server.mjs <port> <marker> <hits file>
import { appendFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';

const [port, marker, hitsFile] = process.argv.slice(2);
writeFileSync(hitsFile, '');
createServer((request, response) => {
  appendFileSync(hitsFile, `HIT ${request.url}\n`);
  response.writeHead(200, { 'content-type': 'text/plain' });
  response.end(marker);
}).listen(Number(port), '127.0.0.1');
