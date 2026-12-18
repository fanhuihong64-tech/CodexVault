import { describe, expect, it } from 'vitest';
import {
  LanzouAuthError,
  LanzouClient,
  LanzouError,
  hasLanzouSession,
  lanzouCookieHeader,
  mergeLanzouCookies,
  type LanzouFetch
} from '../src/main/vault/lanzou-client';

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

function headerValue(init: RequestInit | undefined, name: string): string {
  const headers = (init?.headers ?? {}) as Record<string, string>;
  return headers[name] ?? Object.entries(headers).find(([key]) => key.toLowerCase() === name.toLowerCase())?.[1] ?? '';
}

describe('lanzou client', () => {
  it('normalizes cookies and builds the cookie header', () => {
    const merged = mergeLanzouCookies(
      [{ name: 'ylogin', value: '1' }, { name: 'phpdisk_info', value: 'old' }],
      [{ name: 'phpdisk_info', value: 'new', domain: '.woozooo.com' }]
    );
    expect(hasLanzouSession(merged)).toBe(true);
    expect(lanzouCookieHeader(merged)).toBe('ylogin=1; phpdisk_info=new');
    expect(hasLanzouSession([{ name: 'ylogin', value: '1' }])).toBe(false);
  });

  it('finds or creates the CodexVault folder', async () => {
    const calls: string[] = [];
    const fetchImpl: LanzouFetch = async (url, init) => {
      const body = String(init?.body ?? '');
      calls.push(url + ' | ' + body);
      expect(headerValue(init, 'Cookie')).toContain('ylogin=12345');
      expect(headerValue(init, 'Cookie')).toContain('phpdisk_info=token');
      expect(body).toContain('task=47');
      if (url.includes('uid=12345')) {
        if (calls.length === 1) return json({ info: 1, text: [{ fol_id: '77', name: 'CodexVault' }] });
        return json({ info: 1, text: [] });
      }
      return json({ info: 0 });
    };
    const client = new LanzouClient({
      baseUrl: 'https://lz.test/',
      cookies: [{ name: 'ylogin', value: '12345' }, { name: 'phpdisk_info', value: 'token' }],
      fetchImpl
    });
    expect(await client.ensureFolder('CodexVault')).toEqual({ id: '77', name: 'CodexVault' });
    expect(calls[0]).toContain('https://lz.test/doupload.php?uid=12345');
    expect(calls[0]).toContain('task=47');
    expect(calls[0]).toContain('folder_id=-1');

    const createdCalls: string[] = [];
    const creatingFetch: LanzouFetch = async (url, init) => {
      const body = String(init?.body ?? '');
      createdCalls.push(body);
      if (body.includes('task=2')) return json({ zt: 1, info: 'ok', text: '88' });
      return json({ info: 1, text: [] });
    };
    const creator = new LanzouClient({ baseUrl: 'https://lz.test', cookies: client.getCookies(), fetchImpl: creatingFetch });
    expect(await creator.ensureFolder('CodexVault')).toEqual({ id: '88', name: 'CodexVault' });
    expect(createdCalls.some((body) => body.includes('task=2') && body.includes('folder_name=CodexVault') && body.includes('parent_id=-1'))).toBe(true);
  });

  it('uploads multipart files and lists pages', async () => {
    let uploadBody: Buffer | null = null;
    let uploadContentType = '';
    const fileData = Buffer.from('PK\u0003\u0004zip-bytes', 'utf8');
    const fetchImpl: LanzouFetch = async (url, init) => {
      if (url.endsWith('/html5up.php')) {
        uploadBody = Buffer.isBuffer(init?.body) ? (init?.body as Buffer) : null;
        uploadContentType = headerValue(init, 'Content-Type');
        return json({ zt: 1, text: [{ id: '555', name_all: 'CodexVault-20261217.zip' }] });
      }
      const body = String(init?.body ?? '');
      if (body.includes('task=5')) {
        if (body.includes('pg=1')) return json({ info: 1, text: [{ id: '1', name_all: 'CodexVault-a.zip', time: '2026-12-17 16:30', size: '12 KB' }] });
        return json({ info: 0, text: [] });
      }
      if (body.includes('task=6')) return json({ zt: 1 });
      if (body.includes('task=22')) return json({ zt: 1, info: { is_newd: 'https://pan.lanzouo.com/', f_id: 'abc', pwd: '', onof: 1, name: 'CodexVault-a.zip' } });
      return json({ zt: 0, info: 'unexpected' });
    };
    const client = new LanzouClient({ baseUrl: 'https://lz.test', cookies: [{ name: 'ylogin', value: '1' }, { name: 'phpdisk_info', value: 't' }], fetchImpl });
    const uploaded = await client.uploadFile('99', 'CodexVault-20261217.zip', fileData);
    expect(uploaded).toEqual({ id: '555', name: 'CodexVault-20261217.zip' });
    expect(uploadContentType).toMatch(/^multipart\/form-data; boundary=----CodexVault/);
    const boundary = uploadContentType.split('boundary=')[1];
    expect(uploadBody).not.toBeNull();
    const body: Buffer = uploadBody ?? Buffer.alloc(0);
    const text = body.toString('latin1');
    expect(text).toContain('name="task"\r\n\r\n1\r\n');
    expect(text).toContain('name="folder_id_bb_n"\r\n\r\n99\r\n');
    expect(text).toContain('name="name"\r\n\r\nCodexVault-20261217.zip\r\n');
    expect(text).toContain('name="upload_file"; filename="CodexVault-20261217.zip"');
    expect(body.includes(fileData)).toBe(true);
    expect(text).toContain('--' + boundary + '--');

    const files = await client.listFiles('99');
    expect(files).toEqual([{ id: '1', name: 'CodexVault-a.zip', time: '2026-12-17 16:30', size: '12 KB' }]);
    await client.deleteFile('1');
    const share = await client.getShareInfo('1');
    expect(share.shareUrl).toBe('https://pan.lanzouo.com/abc');
  });

  it('maps login-not responses to an auth error', async () => {
    const client = new LanzouClient({
      baseUrl: 'https://lz.test',
      cookies: [],
      fetchImpl: async () => json({ zt: 9, info: 'login not', text: 'error' })
    });
    await expect(client.listFolders()).rejects.toBeInstanceOf(LanzouAuthError);
  });

  it('resolves share pages through iframe, ajaxm and redirect', async () => {
    const seen: string[] = [];
    const fetchImpl: LanzouFetch = async (url, init) => {
      seen.push(url);
      if (url === 'https://pan.lanzouo.com/abc') {
        return new Response('<html><iframe src="/fn?file=abc&p=1234"></iframe></html>', { status: 200 });
      }
      if (url === 'https://pan.lanzouo.com/fn?file=abc&p=1234') {
        return new Response("<script>var data = {'sign':'SIGN12345678','p':'1234'};</script>", { status: 200 });
      }
      if (url === 'https://pan.lanzouo.com/ajaxm.php') {
        const body = String(init?.body ?? '');
        expect(body).toContain('action=downprocess');
        expect(body).toContain('sign=SIGN12345678');
        expect(body).toContain('ves=1');
        expect(body).toContain('p=1234');
        return json({ zt: 1, dom: 'https://dl.lz.test', url: 'xyz' });
      }
      if (url === 'https://dl.lz.test/file/xyz') {
        return new Response(null, { status: 302, headers: { location: 'https://cdn.lz.test/blob/file.zip' } });
      }
      if (url === 'https://cdn.lz.test/blob/file.zip') {
        return new Response(Buffer.from('PK\u0003\u0004downloaded-zip'), { status: 200 });
      }
      return new Response('not found', { status: 404 });
    };
    const client = new LanzouClient({ baseUrl: 'https://pc.woozooo.com', cookies: [{ name: 'ylogin', value: '1' }], fetchImpl });
    const data = await client.downloadFromShare('https://pan.lanzouo.com/abc');
    expect(data.toString('utf8')).toBe('PK\u0003\u0004downloaded-zip');
    expect(seen).toContain('https://dl.lz.test/file/xyz');
  });

  it('uses the new isngis share page, ajaxfile.php and solves the jump-page challenge', async () => {
    const seen: string[] = [];
    const solved: string[] = [];
    const fetchImpl: LanzouFetch = async (url, init) => {
      seen.push(url);
      if (url === 'https://wwalo.lanzouq.com/abc') {
        return new Response("<html><script>var kdns = 1; var isngis = 'NEWSIGN123';</script></html>", { status: 200 });
      }
      if (url === 'https://apifile2.woozooo.com/ajaxfile.php?file=98765') {
        expect(init?.method).toBe('POST');
        const body = String(init?.body ?? '');
        expect(body).toContain('action=downprocess');
        expect(body).toContain('sign=NEWSIGN123');
        expect(body).toContain('kd=1');
        expect(body).toContain('p=4321');
        expect(headerValue(init, 'Referer')).toBe('https://wwalo.lanzouq.com/abc');
        return json({ zt: 1, dom: 'https://developer4.lanrar.com', url: '?jump-token' });
      }
      if (url === 'https://developer4.lanrar.com/file/?jump-token') {
        if (!headerValue(init, 'Cookie').includes('acw_sc__v2=solved-lanrar')) {
          return new Response(
            "<html><script>var arg1='ABC';(function(){document.cookie='acw_sc__v2=1;path=/';location.href=location.href;})();</script></html>",
            { status: 200 }
          );
        }
        expect(init?.redirect).toBe('manual');
        expect(headerValue(init, 'Accept')).toContain('text/html');
        return new Response(null, { status: 302, headers: { location: 'https://zip3.webgetstore.com/blob/file' } });
      }
      if (url === 'https://zip3.webgetstore.com/blob/file') {
        return new Response(Buffer.from('PK\u0003\u0004new-flow'), { status: 200 });
      }
      return new Response('not found', { status: 404 });
    };
    const client = new LanzouClient({
      baseUrl: 'https://pc.woozooo.com',
      cookies: [{ name: 'ylogin', value: '1' }],
      fetchImpl,
      solvePage: async (url) => {
        solved.push(url);
        return [{ name: 'acw_sc__v2', value: 'solved-lanrar', domain: 'developer4.lanrar.com' }];
      }
    });
    const data = await client.downloadFromShare('https://wwalo.lanzouq.com/abc', '4321', '98765');
    expect(data.toString('utf8')).toBe('PK\u0003\u0004new-flow');
    expect(solved).toEqual(['https://developer4.lanrar.com/file/?jump-token']);
    expect(seen).toContain('https://apifile2.woozooo.com/ajaxfile.php?file=98765');
  });

  it('uses the custom base for ajaxfile.php when a mock or custom Lanzou base is configured', async () => {
    const seen: string[] = [];
    const fetchImpl: LanzouFetch = async (url) => {
      seen.push(url);
      if (url === 'https://lz.test/share/abc') {
        return new Response("<html><script>var kdns = 1; var isngis = 'SIGN99999';</script></html>", { status: 200 });
      }
      if (url === 'https://lz.test/ajaxfile.php?file=55') {
        return json({ zt: 1, dom: 'https://lz.test', url: 'dl-55' });
      }
      if (url === 'https://lz.test/file/dl-55') {
        return new Response(null, { status: 302, headers: { location: 'https://lz.test/download/55' } });
      }
      if (url === 'https://lz.test/download/55') {
        return new Response(Buffer.from('PK-zip'), { status: 200 });
      }
      return new Response('not found', { status: 404 });
    };
    const client = new LanzouClient({ baseUrl: 'https://lz.test', cookies: [{ name: 'ylogin', value: '1' }], fetchImpl });
    const data = await client.downloadFromShare('https://lz.test/share/abc', '', '55');
    expect(data.toString('utf8')).toBe('PK-zip');
    expect(seen).toContain('https://lz.test/ajaxfile.php?file=55');
  });

  it('reports the HTTP status when an API endpoint returns a non-JSON error page', async () => {
    const client = new LanzouClient({
      baseUrl: 'https://pc.woozooo.com',
      fetchImpl: async () => new Response('<!DOCTYPE html><html><body>404</body></html>', { status: 404 })
    });
    await expect(client.uploadFile('99', 'CodexVault-20261217.zip', Buffer.from('PK'))).rejects.toMatchObject({
      message: '蓝奏云接口请求失败（HTTP 404）。',
      kind: 'format'
    });
  });

  it('reports JS challenge pages so the caller can solve them in a browser', async () => {
    const client = new LanzouClient({
      baseUrl: 'https://lz.test',
      fetchImpl: async () => new Response("<html><script>var arg1='ABC';document.cookie='acw_sc__v2=1';location.href=location.href;</script></html>", { status: 200 })
    });
    await expect(client.downloadFromShare('https://pan.lanzouo.com/abc')).rejects.toMatchObject({ kind: 'challenge' });
    await expect(client.downloadFromShare('https://pan.lanzouo.com/abc')).rejects.toBeInstanceOf(LanzouError);
  });
});
