import http from 'node:http';

/**
 * Local mock of the Lanzou Cloud endpoints used by the cloud backup integration.
 * Used only by the end-to-end smoke test; never contacts the network.
 */
export async function startMockLanzou() {
  const username = 'vaultdemo';
  const password = 'Lanzou#Demo2026';
  const sessionCookie = 'phpdisk_info=vault-demo-token';
  const folders = [];
  const files = [];
  let nextFolderId = 100;
  let nextFileId = 1000;
  const log = [];
  const counts = { login: 0, authorize: 0, folder: 0, upload: 0, delete: 0, share: 0, complete: 0, download: 0, profile: 0 };
  let port = 0;
  let baseUrl = '';

  function cookiesOf(req) {
    const raw = req.headers.cookie ?? '';
    const map = {};
    for (const part of raw.split(';')) {
      const idx = part.indexOf('=');
      if (idx > 0) map[part.slice(0, idx).trim()] = part.slice(idx + 1).trim();
    }
    return map;
  }

  function hasSession(req) {
    return cookiesOf(req).ylogin === '12345' && cookiesOf(req).phpdisk_info === 'vault-demo-token';
  }

  function sendJson(res, status, body, extraHeaders = {}) {
    const payload = JSON.stringify(body);
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(payload),
      'Cache-Control': 'no-store',
      ...extraHeaders
    });
    res.end(payload);
  }

  function sendHtml(res, status, html, extraHeaders = {}) {
    res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', ...extraHeaders });
    res.end(html);
  }

  function readBody(req) {
    return new Promise((resolve) => {
      const chunks = [];
      req.on('data', (chunk) => chunks.push(chunk));
      req.on('end', () => resolve(Buffer.concat(chunks)));
    });
  }

  function parseMultipart(buffer, contentType) {
    const match = /boundary=(.+)$/.exec(contentType || '');
    if (!match) return { fields: {}, file: null };
    const boundary = Buffer.from('--' + match[1].replace(/^"|"$/g, ''));
    const parts = [];
    let index = buffer.indexOf(boundary);
    while (index >= 0) {
      const start = index + boundary.length;
      const next = buffer.indexOf(boundary, start);
      if (next < 0) break;
      parts.push(buffer.subarray(start, next));
      index = next;
    }
    const fields = {};
    let file = null;
    for (const part of parts) {
      let segment = part;
      if (segment.subarray(0, 2).toString('latin1') === '\r\n') segment = segment.subarray(2);
      if (segment.subarray(0, 2).toString('latin1') === '--') continue;
      if (segment.subarray(segment.length - 2).toString('latin1') === '\r\n') segment = segment.subarray(0, segment.length - 2);
      const headEnd = segment.indexOf('\r\n\r\n');
      if (headEnd < 0) continue;
      const head = segment.subarray(0, headEnd).toString('latin1');
      const content = segment.subarray(headEnd + 4);
      const nameMatch = /name="([^"]+)"/.exec(head);
      if (!nameMatch) continue;
      const filenameMatch = /filename="([^"]*)"/.exec(head);
      if (filenameMatch) file = { field: nameMatch[1], filename: filenameMatch[1], data: Buffer.from(content) };
      else fields[nameMatch[1]] = content.toString('utf8');
    }
    return { fields, file };
  }

  function loginPageHtml() {
    return [
      '<!doctype html>',
      '<html lang="zh-CN">',
      '<head><meta charset="utf-8"><title>登录</title>',
      '<style>*{box-sizing:border-box}[hidden]{display:none !important}body{margin:0;min-height:100vh;display:grid;place-items:center;font-family:system-ui,sans-serif;background:#f4f5f7;color:#1c2430}.card{width:340px;background:#fff;border:1px solid #e3e7ee;border-radius:12px;padding:28px 24px}.card h1{margin:0 0 18px;font-size:20px}form{display:flex;flex-direction:column;gap:10px}input{height:40px;padding:0 12px;border:1px solid #cfd6e0;border-radius:8px;font-size:14px}#s3{border:none;border-radius:8px;background:#2454d6;color:#fff;font-size:14px;font-weight:600;cursor:pointer}#msg{margin-top:10px;padding:8px 10px;border-radius:8px;background:#fdecec;color:#9a2b2b;font-size:12.5px}</style>',
      '</head><body>',
      '<main class="card"><h1>蓝奏云</h1>',
      '<form id="login-form" novalidate>',
      '<input type="text" id="username" name="username" placeholder="用户名/账号" autocomplete="off" />',
      '<input type="password" id="password" name="password" placeholder="输入密码" autocomplete="off" />',
      '<input type="submit" id="s3" value="登 录" />',
      '<div id="msg" role="alert" hidden></div>',
      '</form></main>',
      '<script>',
      '(function () {',
      '  var form = document.getElementById("login-form");',
      '  var msg = document.getElementById("msg");',
      '  form.addEventListener("submit", function (event) {',
      '    event.preventDefault();',
      '    msg.hidden = true;',
      '    fetch("/mock-lanzou/login", {',
      '      method: "POST",',
      '      headers: { "Content-Type": "application/json" },',
      '      body: JSON.stringify({ username: document.getElementById("username").value, password: document.getElementById("password").value })',
      '    }).then(function (res) { return res.json().then(function (body) { return { ok: res.ok, body: body }; }); })',
      '      .then(function (result) {',
      '        if (!result.ok) { msg.textContent = result.body.message || "登录失败"; msg.hidden = false; return; }',
      '        window.location.href = "/mydisk.php";',
      '      });',
      '  });',
      '})();',
      '</script>',
      '</body></html>'
    ].join('\n');
  }

  function sharePageHtml(file) {
    return (
      '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>' +
      file.name +
      '</title></head><body><h1>' +
      file.name +
      '</h1><input type="text" id="pwd"><script>var kdns = 1; var isngis = \'MOCK-SIGN-' +
      file.id +
      '\';</script></body></html>'
    );
  }

  function challengeHtml() {
    return '<html><script>document.cookie="acw_sc__v2=lanzou-solved; path=/";var arg1="MOCKCHALLENGE";location.reload();</script></html>';
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://' + (req.headers.host ?? '127.0.0.1'));
    const entry = { method: req.method, path: url.pathname, ok: false };
    log.push(entry);

    if (req.method === 'GET' && url.pathname === '/account.php') {
      counts.authorize += 1;
      sendHtml(res, 200, loginPageHtml());
      return;
    }

    if (req.method === 'POST' && url.pathname === '/mock-lanzou/login') {
      counts.login += 1;
      const raw = await readBody(req);
      let body = {};
      try {
        body = JSON.parse(raw.toString('utf8'));
      } catch {
        body = {};
      }
      if (body.username === username && body.password === password) {
        entry.ok = true;
        sendJson(
          res,
          200,
          { ok: true },
          { 'Set-Cookie': ['ylogin=12345; Path=/; HttpOnly', sessionCookie + '; Path=/; HttpOnly'] }
        );
      } else {
        sendJson(res, 401, { message: '账号或密码错误' });
      }
      return;
    }

    if (req.method === 'GET' && url.pathname === '/mydisk.php') {
      if (url.searchParams.get('item') === 'profile') counts.profile += 1;
      const profileScript = hasSession(req) ? '<script>function utcn(){return "/u/vaultdemo";}</script>' : '';
      sendHtml(res, 200, '<!doctype html><html><head><meta charset="utf-8"><title>我的文件</title></head><body>' + (hasSession(req) ? '我的文件 · <a href="/u/vaultdemo">vaultdemo</a>' : 'please log in') + profileScript + '</body></html>');
      return;
    }

    if (req.method === 'POST' && url.pathname === '/doupload.php') {
      const raw = (await readBody(req)).toString('utf8');
      if (!hasSession(req)) {
        sendJson(res, 200, { zt: 9, info: 'login not', text: 'error' });
        return;
      }
      const params = new URLSearchParams(raw);
      const task = params.get('task');
      if (task === '47') {
        entry.ok = true;
        sendJson(res, 200, {
          info: 1,
          text: folders.map((folder) => ({ fol_id: String(folder.id), name: folder.name, onof: '1', folder_des: '' })),
          folder_path: [{ folderid: '-1', name: '根目录' }]
        });
        return;
      }
      if (task === '2') {
        counts.folder += 1;
        const folder = { id: nextFolderId++, name: params.get('folder_name') || 'folder', parentId: params.get('parent_id') || '-1' };
        folders.push(folder);
        entry.ok = true;
        sendJson(res, 200, { zt: 1, info: 'ok', text: String(folder.id) });
        return;
      }
      if (task === '5') {
        const folderId = params.get('folder_id') || '';
        const pg = params.get('pg') || '1';
        const list = files.filter((file) => String(file.folderId) === folderId);
        entry.ok = true;
        if (pg === '1') {
          sendJson(res, 200, {
            info: 1,
            text: list.map((file) => ({ id: String(file.id), name_all: file.name, time: file.time, size: file.sizeLabel, downs: 0, onof: '1', is_des: 0 }))
          });
        } else {
          sendJson(res, 200, { info: 0, text: [] });
        }
        return;
      }
      if (task === '6') {
        counts.delete += 1;
        const fileId = params.get('file_id') || '';
        const idx = files.findIndex((file) => String(file.id) === fileId);
        if (idx >= 0) files.splice(idx, 1);
        entry.ok = true;
        sendJson(res, 200, { zt: 1 });
        return;
      }
      if (task === '22') {
        const fileId = params.get('file_id') || '';
        const file = files.find((item) => String(item.id) === fileId);
        if (!file) {
          sendJson(res, 200, { zt: 0, info: 'file not found' });
          return;
        }
        entry.ok = true;
        sendJson(res, 200, { zt: 1, info: { is_newd: baseUrl + '/share', f_id: 'share-' + file.id, pwd: '', onof: 1, name: file.name } });
        return;
      }
      sendJson(res, 200, { zt: 0, info: 'unknown task' });
      return;
    }

    if (req.method === 'POST' && url.pathname === '/html5up.php') {
      const raw = await readBody(req);
      if (!hasSession(req)) {
        sendJson(res, 200, { zt: 9, info: 'login not', text: 'error' });
        return;
      }
      const parsed = parseMultipart(raw, req.headers['content-type']);
      if (!parsed.file || !parsed.fields.folder_id_bb_n) {
        sendJson(res, 200, { zt: 0, info: 'bad upload', text: '' });
        return;
      }
      counts.upload += 1;
      const data = parsed.file.data;
      const now = new Date();
      const pad = (value) => String(value).padStart(2, '0');
      const file = {
        id: nextFileId++,
        folderId: parsed.fields.folder_id_bb_n,
        name: parsed.fields.name || parsed.file.filename,
        data,
        time: now.getFullYear() + '-' + pad(now.getMonth() + 1) + '-' + pad(now.getDate()) + ' ' + pad(now.getHours()) + ':' + pad(now.getMinutes()),
        sizeLabel: Math.max(1, Math.round(data.length / 1024)) + ' KB'
      };
      files.push(file);
      entry.ok = true;
      sendJson(res, 200, { zt: 1, info: 1, text: [{ id: String(file.id), name_all: file.name }] });
      return;
    }

    if (req.method === 'GET' && url.pathname.startsWith('/share/')) {
      const key = url.pathname.slice('/share/'.length);
      const file = files.find((item) => 'share-' + item.id === key);
      if (!file) {
        sendHtml(res, 404, 'not found');
        return;
      }
      if (cookiesOf(req).acw_sc__v2 !== 'lanzou-solved') {
        sendHtml(res, 200, challengeHtml());
        return;
      }
      counts.share += 1;
      entry.ok = true;
      sendHtml(res, 200, sharePageHtml(file));
      return;
    }

    if (req.method === 'GET' && url.pathname === '/fn') {
      const key = url.searchParams.get('file') ?? '';
      const id = key.startsWith('share-') ? key.slice('share-'.length) : '';
      sendHtml(res, 200, '<html><body><script>var data = {\'sign\':\'MOCK-SIGN-' + id + '\',\'p\':\'\'};</script></body></html>');
      return;
    }

    if (req.method === 'POST' && (url.pathname === '/ajaxm.php' || url.pathname === '/ajaxfile.php')) {
      const raw = (await readBody(req)).toString('utf8');
      const params = new URLSearchParams(raw);
      const sign = params.get('sign') ?? '';
      const signId = sign.startsWith('MOCK-SIGN-') ? sign.slice('MOCK-SIGN-'.length) : '';
      const queryId = url.searchParams.get('file') ?? '';
      if (url.pathname === '/ajaxfile.php' && (!queryId || queryId !== signId || !params.get('kd'))) {
        sendJson(res, 200, { zt: 0, info: 'bad request' });
        return;
      }
      const id = queryId || signId;
      const file = files.find((item) => String(item.id) === id);
      if (!file || params.get('action') !== 'downprocess') {
        sendJson(res, 200, { zt: 0, info: 'bad sign' });
        return;
      }
      entry.ok = true;
      sendJson(res, 200, { zt: 1, dom: baseUrl, url: 'dl-' + id });
      return;
    }

    if (req.method === 'GET' && url.pathname.startsWith('/file/dl-')) {
      const id = url.pathname.slice('/file/dl-'.length);
      res.writeHead(302, { Location: baseUrl + '/download/' + id });
      res.end();
      return;
    }

    if (req.method === 'GET' && url.pathname.startsWith('/download/')) {
      const id = url.pathname.slice('/download/'.length);
      const file = files.find((item) => String(item.id) === id);
      if (!file) {
        res.writeHead(404);
        res.end();
        return;
      }
      counts.download += 1;
      entry.ok = true;
      res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Length': file.data.length });
      res.end(file.data);
      return;
    }

    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('not found');
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  port = typeof address === 'object' && address ? address.port : 0;
  baseUrl = 'http://127.0.0.1:' + port;

  return {
    port,
    baseUrl,
    username,
    password,
    folders,
    files,
    log,
    counts,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      })
  };
}
