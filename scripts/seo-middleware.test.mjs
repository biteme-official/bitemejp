import assert from 'node:assert/strict';
import { readFile, mkdir } from 'node:fs/promises';
import { test } from 'node:test';
import { build } from 'esbuild';

await mkdir('node_modules/.cache', { recursive: true });
await build({
  entryPoints: ['middleware.ts'],
  outfile: 'node_modules/.cache/seo-middleware-test.mjs',
  bundle: true,
  platform: 'node',
  format: 'esm',
});
const { default: middleware, replaceSpaHead, isKnownRoute } =
  await import('../node_modules/.cache/seo-middleware-test.mjs');
const shell = await readFile('dist/index.html', 'utf8');

function withStaticShell(run) {
  const original = globalThis.fetch;
  globalThis.fetch = async (url) => {
    assert.equal(new URL(url).pathname, '/index.html');
    return new Response(shell, { status: 200, headers: { 'Content-Type': 'text/html' } });
  };
  return Promise.resolve().then(run).finally(() => { globalThis.fetch = original; });
}

for (const route of ['/bf', '/black-friday']) {
  test(`${route} is a real React route`, () => assert.ok(isKnownRoute(route)));
}

test('the route shell retains the exact app bootstrap while replacing only head metadata', () => {
  const page = replaceSpaHead(shell, {
    title: 'About & BITE ME', description: 'A "test"', canonical: 'https://biteme.co.jp/about',
  });
  assert.match(page, /<title>About &amp; BITE ME<\/title>/);
  assert.match(page, /content="A &quot;test&quot;"/);
  assert.match(page, /rel="canonical" href="https:\/\/biteme.co.jp\/about"/);
  assert.equal((page.match(/rel="canonical"/g) || []).length, 1);
  assert.equal(page.slice(page.indexOf('<body')), shell.slice(shell.indexOf('<body')));
});

test('missing page has HTTP 404, noindex and unchanged SPA body for browser', async () => {
  await withStaticShell(async () => {
    const response = await middleware(new Request('https://biteme.co.jp/does-not-exist', {
      headers: { 'user-agent': 'Mozilla/5.0' },
    }));
    assert.equal(response.status, 404);
    const body = await response.text();
    assert.match(body, /<meta name="robots" content="noindex"/);
    assert.doesNotMatch(body, /rel="canonical"/);
    assert.equal(body.slice(body.indexOf('<body')), shell.slice(shell.indexOf('<body')));
  });
});

test('About and a valid blog article have URL-specific raw metadata', async () => {
  await withStaticShell(async () => {
    const about = await middleware(new Request('https://biteme.co.jp/about'));
    assert.equal(about.status, 200);
    assert.match(await about.text(), /rel="canonical" href="https:\/\/biteme.co.jp\/about"/);
    const blog = await middleware(new Request('https://biteme.co.jp/blog/how-to-choose-nosework-toy-dog-skill-level'));
    assert.equal(blog.status, 200);
    assert.match(await blog.text(), /<meta property="og:type" content="article"/);
  });
});

test('unknown blog slug returns HTTP 404', async () => {
  await withStaticShell(async () => {
    const response = await middleware(new Request('https://biteme.co.jp/blog/not-real'));
    assert.equal(response.status, 404);
  });
});

test('a confirmed missing product returns HTTP 404 for a browser', async () => {
  const original = globalThis.fetch;
  process.env.VITE_SHOPIFY_STORE_DOMAIN = 'test.myshopify.com';
  process.env.SHOPIFY_STOREFRONT_PRIVATE_TOKEN = 'test-only';
  globalThis.fetch = async (url) => {
    if (String(url).endsWith('/graphql.json')) return Response.json({ data: { product: null } });
    assert.equal(new URL(url).pathname, '/index.html');
    return new Response(shell, { status: 200 });
  };
  try {
    const response = await middleware(new Request('https://biteme.co.jp/product/1234', {
      headers: { 'user-agent': 'Mozilla/5.0' },
    }));
    assert.equal(response.status, 404);
    assert.match(await response.text(), /name="robots" content="noindex"/);
  } finally {
    globalThis.fetch = original;
    delete process.env.VITE_SHOPIFY_STORE_DOMAIN;
    delete process.env.SHOPIFY_STOREFRONT_PRIVATE_TOKEN;
  }
});
