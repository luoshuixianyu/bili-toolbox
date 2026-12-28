'use strict';
const http = require('node:http');
const https = require('node:https');

// Node 26 内置 fetch 的 HTTP/2 空闲会话可能在请求结束后抛出未处理的流错误。
// 外部接口固定走 HTTP/1.1，保留中断信号，不跟随重定向或转发密钥。
function request(input, { method = 'GET', headers, signal, body } = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(input);
    const client = url.protocol === 'https:' ? https : http;
    const req = client.request(url, { method, headers, signal }, res => {
      const chunks = [];
      let size = 0;
      res.on('error', reject);
      res.on('data', chunk => {
        size += chunk.length;
        if (size > 8 * 1024 * 1024) res.destroy(new Error('响应体过大'));
        else chunks.push(chunk);
      });
      res.on('end', () => {
        const status = res.statusCode;
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve({ status, ok: status >= 200 && status < 300,
          headers: { get: name => res.headers[name.toLowerCase()] },
          json: async () => JSON.parse(raw) });
      });
    });
    req.on('error', reject);
    req.end(body);
  });
}
module.exports = { request };
