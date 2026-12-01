/**
 * 零依赖测试服务器：用于在 http://127.0.0.1:17990 打开通用字幕测试页。
 * 用法：node test/serve.js
 * 注意：扩展的通用字幕模块需要你在侧栏点击「在此站点启用」授予该源权限。
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PORT = Number(process.env.TB_TEST_PORT || 17990);
const ROOT = path.dirname(fileURLToPath(import.meta.url));

const server = http.createServer((req, res) => {
  const pathname = new URL(req.url ?? '/', `http://127.0.0.1:${PORT}`).pathname;
  const file = pathname === '/' ? 'vtt-demo.html' : pathname.replace(/^\/+/, '');
  const full = path.join(ROOT, file);
  if (!full.startsWith(ROOT)) {
    res.writeHead(403).end('forbidden');
    return;
  }
  fs.readFile(full, (err, buf) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('not found');
      return;
    }
    const type = full.endsWith('.html') ? 'text/html; charset=utf-8' : 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' }).end(buf);
  });
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`测试页：http://127.0.0.1:${PORT}/`);
  console.log('在扩展侧栏点击「在此站点启用」后，通用字幕模块会注入本页。');
});
