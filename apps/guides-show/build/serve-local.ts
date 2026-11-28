/// <reference types="bun-types" />
/**
 * Serve the local viewer build under /v1/. CORS lets file:// exports use it.
 *   bun build/serve-local.ts [--port 8787]
 */
import path from 'node:path';

const args = process.argv.slice(2);
const portFlag = args.indexOf('--port');
const port = portFlag < 0 ? 8787 : Number(args[portFlag + 1]);
const root = path.resolve(import.meta.dirname, '../dist/viewer');
const server = Bun.serve({
  hostname: '127.0.0.1',
  port,
  async fetch(req) {
    const pathname = new URL(req.url).pathname;
    const asset = pathname.slice('/v1/'.length);
    if (!pathname.startsWith('/v1/') || asset.length > 509 ||
        !/^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/.test(asset) || asset.includes('..')) {
      return new Response('not found', { status: 404 });
    }

    const file = Bun.file(path.join(root, asset));
    if (!(await file.exists())) return new Response('not found', { status: 404 });
    return new Response(file, {
      headers: {
        'Content-Type': file.type,
        'Cache-Control': 'public, max-age=31536000, immutable',
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
        'Access-Control-Allow-Headers': 'Range, Content-Type',
        'Access-Control-Expose-Headers': 'Content-Length, Content-Range, ETag',
        'Cross-Origin-Resource-Policy': 'cross-origin',
        'Timing-Allow-Origin': '*',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  },
});
console.log(`serving ${root} at ${new URL('/v1/', server.url)}`);
