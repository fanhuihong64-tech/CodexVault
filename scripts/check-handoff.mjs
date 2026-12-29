// Optional Windows integration check. No API key, real session, vault, or paid model.
// Only the loopback fixture supplies tool calls. All writes stay in the fresh test project.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, mkdtemp, writeFile, readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { once } from 'node:events';

const installation = execFileSync(
  'powershell.exe',
  [
    '-NoProfile',
    '-NonInteractive',
    '-Command',
    '(Get-AppxPackage -Name OpenAI.Codex | Select-Object -First 1).InstallLocation',
  ],
  { windowsHide: true, encoding: 'utf8' },
).trim();
assert.ok(installation);
const root = resolve('artifacts');
await mkdir(root, { recursive: true });
const home = await mkdtemp(join(root, 'handoff-'));
assert.ok(!home.includes("'"));
const cwd = join(home, 'project');
await mkdir(cwd);
const origin = randomUUID(),
  threadId = randomUUID(),
  interrupted = randomUUID();
const timestamp = new Date().toISOString(),
  date = timestamp.slice(0, 10);
const session = join(home, 'sessions', ...date.split('-'));
await mkdir(session, { recursive: true });
const events = [
  {
    type: 'session_meta',
    payload: {
      id: threadId,
      timestamp,
      cwd,
      originator: 'codex_cli_rs',
      cli_version: '0.180.0',
      source: 'cli',
      model_provider: 'fixture',
    },
  },
  {
    type: 'event_msg',
    payload: { type: 'task_started', turn_id: interrupted, started_at: Math.floor(Date.now() / 1000) },
  },
  {
    type: 'response_item',
    payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: origin }] },
  },
  {
    type: 'event_msg',
    payload: { type: 'user_message', message: origin, images: [], local_images: [], text_elements: [] },
  },
  {
    type: 'event_msg',
    payload: {
      type: 'task_complete',
      turn_id: interrupted,
      last_agent_message: null,
      error: { message: 'fixture interruption', codex_error_info: 'usage_limit_exceeded' },
      completed_at: Math.floor(Date.now() / 1000),
    },
  },
];
const file = join(
  session,
  'rollout-' + timestamp.slice(0, 19).replaceAll(':', '-') + '-' + threadId + '.jsonl',
);
const prefix = events.map((e) => JSON.stringify({ ...e, timestamp }) + '\n').join('');
await writeFile(file, prefix);
const calls = [
  "Set-Content -LiteralPath 'trial.txt' -Value 'fixture-result-520'",
  "Get-Content -LiteralPath 'trial.txt'",
];
const requests = [];
const server = createServer(async (req, res) => {
  if (req.method !== 'POST' || req.url !== '/v1/responses') {
    res.writeHead(404).end();
    return;
  }
  let body = '';
  for await (const chunk of req) body += chunk;
  const n = requests.length;
  requests.push(body);
  const item =
    n < calls.length
      ? {
          type: 'function_call',
          id: 'fc_' + n,
          call_id: 'cmd_' + n,
          name: 'exec_command',
          arguments: JSON.stringify({ cmd: calls[n], login: false, workdir: cwd }),
          status: 'completed',
        }
      : {
          type: 'message',
          id: 'msg_ok',
          role: 'assistant',
          content: [{ type: 'output_text', text: 'OK' }],
          phase: 'final_answer',
        };
  const id = 'fixture_' + n;
  const output = [
    { type: 'response.created', response: { id } },
    { type: 'response.output_item.done', output_index: 0, item },
    {
      type: 'response.completed',
      response: {
        id,
        status: 'completed',
        output: [item],
        usage: { input_tokens: 10, output_tokens: 1, total_tokens: 11 },
      },
    },
  ];
  res
    .writeHead(200, { 'content-type': 'text/event-stream' })
    .end(output.map((v) => 'data: ' + JSON.stringify(v) + '\n\n').join(''));
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const conf = [
  "model_provider='fixture'",
  "model='gpt-5'",
  '[model_providers.fixture]',
  "name='Fixture'",
  "base_url='http://127.0.0.1:" + server.address().port + "/v1'",
  "wire_api='responses'",
  'requires_openai_auth=false',
  '[analytics]',
  'enabled=false',
  "[projects.'" + cwd + "']",
  "trust_level='trusted'",
  '[windows]',
  "sandbox='elevated'",
];
await writeFile(join(home, 'config.toml'), conf.join('\n'));
const env = { CODEX_HOME: home, NO_PROXY: '127.0.0.1' };
for (const name of [
  'PATH',
  'SYSTEMROOT',
  'TEMP',
  'TMP',
  'COMSPEC',
  'PROGRAMDATA',
  'WINDIR',
  'PATHEXT',
  'PROGRAMFILES',
  'PROGRAMFILES(X86)',
  'USERNAME',
  'USERPROFILE',
  'LOCALAPPDATA',
  'APPDATA',
]) {
  if (process.env[name]) env[name] = process.env[name];
}
const child = spawn(
  join(installation, 'app', 'resources', 'codex.exe'),
  ['app-server', '--listen', 'stdio://'],
  { cwd: home, env, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] },
);
const timer = setTimeout(() => child.kill(), 60000);
const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
async function read() {
  const line = await lines.next();
  assert.ok(!line.done, 'No App Server response');
  const msg = JSON.parse(line.value);
  assert.ok(!(msg.method && msg.id != null), 'Unexpected approval request');
  return msg;
}
let seq = 0;
async function call(method, params) {
  const id = seq++;
  child.stdin.write(JSON.stringify({ id, method, params }) + '\n');
  for (;;) {
    const msg = await read();
    if (msg.id === id) {
      assert.ok(msg.result, method + ' failed');
      return msg.result;
    }
  }
}
try {
  await call('initialize', {
    capabilities: { experimentalApi: true },
    clientInfo: { name: 'codexvault', version: 'test' },
  });
  child.stdin.write('{"method":"initialized"}\n');
  const aux = join(home, 'visualizations');
  await mkdir(aux);
  const full = await call('thread/resume', {
    threadId,
    modelProvider: 'fixture',
    excludeTurns: true,
    approvalPolicy: 'never',
    sandbox: 'workspace-write',
    runtimeWorkspaceRoots: [cwd, aux],
  });
  assert.ok(full.sandbox.writableRoots.includes(aux));
  await call('thread/unsubscribe', { threadId });
  await new Promise((r) => setTimeout(r, 1500));
  const inherited = await call('thread/resume', {
    threadId,
    modelProvider: 'fixture',
    excludeTurns: true,
    approvalPolicy: 'never',
    sandbox: 'workspace-write',
  });
  assert.ok(inherited.sandbox.writableRoots.includes(aux));
  await call('thread/unsubscribe', { threadId });
  await new Promise((r) => setTimeout(r, 1500));
  const response = await call('thread/resume', {
    runtimeWorkspaceRoots: [cwd],
    threadId,
    modelProvider: 'fixture',
    excludeTurns: true,
    approvalPolicy: 'never',
    sandbox: 'workspace-write',
  });
  assert.equal(response.modelProvider, 'fixture');
  assert.equal(response.thread.id, threadId);
  assert.deepEqual(response.runtimeWorkspaceRoots, [cwd]);
  console.log('Reproduced inherited visualization root, restricted resume to the single authorized project.');
  assert.ok(response.sandbox.writableRoots.every((root) => root === cwd));
  assert.equal(response.sandbox.type, 'workspaceWrite');
  assert.equal(response.sandbox.networkAccess, false);
  const latest = await call('thread/turns/list', {
    threadId,
    sortDirection: 'desc',
    itemsView: 'notLoaded',
    limit: 1,
  });
  assert.equal(latest.data[0].id, interrupted);
  assert.equal(latest.data[0].error.codexErrorInfo, 'usageLimitExceeded');
  const result = await call('turn/start', {
    threadId,
    clientUserMessageId: randomUUID(),
    runtimeWorkspaceRoots: [cwd],
    cwd,
    approvalPolicy: 'never',
    sandboxPolicy: {
      type: 'workspaceWrite',
      writableRoots: [cwd],
      networkAccess: false,
      excludeSlashTmp: true,
      excludeTmpdirEnvVar: true,
    },
    input: [{ type: 'text', text: 'synthetic followup' }],
  });
  for (;;) {
    const msg = await read();
    if (msg.method !== 'turn/completed') continue;
    assert.equal(msg.params.threadId, threadId);
    assert.equal(msg.params.turn.id, result.turn.id);
    assert.equal(msg.params.turn.status, 'completed');
    break;
  }
  assert.equal(requests.length, 3);
  assert.ok(requests.every((body) => body.includes(origin) && body.includes('synthetic followup')));
  assert.ok(requests[2].includes('fixture-result-520'));
  assert.equal((await readFile(join(cwd, 'trial.txt'), 'utf8')).trim(), 'fixture-result-520');
  assert.ok((await readFile(file, 'utf8')).startsWith(prefix));
  console.log(
    'Original thread, retained input, one new turn, sandboxed write and read, matching completion passed.',
  );
  for (const name of ['alpha', 'beta']) {
    const dir = join(home, name),
      work = join(dir, 'work');
    await mkdir(work, { recursive: true });
    await writeFile(
      join(dir, 'config.toml'),
      ["cli_auth_credentials_store='ephemeral'", ...conf.slice(0, 9)].join('\n'),
    );
    const proc = spawn(
      join(installation, 'app', 'resources', 'codex.exe'),
      ['app-server', '--listen', 'stdio://'],
      {
        cwd: work,
        env: { ...env, CODEX_HOME: dir },
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
        timeout: 30000,
      },
    );
    proc.stderr.resume();
    const stream = createInterface({ input: proc.stdout })[Symbol.asyncIterator](),
      pending = [];
    const send = (v) => proc.stdin.write(JSON.stringify(v) + '\n');
    async function rpc(id, method, params) {
      send({ id, method, params });
      for (;;) {
        const line = await stream.next();
        assert.ok(!line.done, method);
        const msg = JSON.parse(line.value);
        if (msg.method === 'turn/completed') pending.push(msg);
        if (msg.id !== id) continue;
        assert.ok(msg.result, method + ' ' + msg.error?.message);
        return msg.result;
      }
    }
    try {
      await rpc(0, 'initialize', {
        clientInfo: { name: 'codexvault', version: 'test' },
        capabilities: { experimentalApi: true },
      });
      send({ method: 'initialized' });
      const claims = {
        email: name + '@example.test',
        exp: Math.ceil(Date.now() / 1000) + 3600,
        'https://api.openai.com/auth': { chatgpt_account_id: name, chatgpt_user_id: name },
      };
      const accessToken = 'e30.' + Buffer.from(JSON.stringify(claims)).toString('base64url') + '.fixture';
      const login = await rpc(1, 'account/login/start', {
        type: 'chatgptAuthTokens',
        accessToken,
        chatgptAccountId: name,
      });
      assert.equal(login.type, 'chatgptAuthTokens');
      // The fixture provider requires no authentication and returns no account profile.
      const started = await rpc(3, 'thread/start', {
        ephemeral: true,
        cwd: work,
        sandbox: 'read-only',
        approvalPolicy: 'never',
        config: { web_search: 'disabled' },
      });
      assert.equal(started.sandbox.type, 'readOnly');
      assert.equal(started.approvalPolicy, 'never');
      assert.notEqual(started.sandbox.networkAccess, true);
      assert.equal(started.thread.ephemeral, true);
      const tid = started.thread.id,
        marker = randomUUID(),
        before = requests.length;
      const response = await rpc(4, 'turn/start', {
        threadId: tid,
        approvalPolicy: 'never',
        sandboxPolicy: { type: 'readOnly', networkAccess: false },
        input: [{ type: 'text', text: marker }],
      });
      for (;;) {
        const msg = pending.shift() || JSON.parse((await stream.next()).value);
        if (
          msg.method !== 'turn/completed' ||
          msg.params.threadId !== tid ||
          msg.params.turn.id !== response.turn.id
        )
          continue;
        assert.equal(msg.params.turn.status, 'completed');
        break;
      }
      assert.equal(requests.length, before + 1);
      assert.ok(requests.at(-1).includes(marker) && !requests.at(-1).includes(origin));
      await assert.rejects(readFile(join(dir, 'auth.json')), { code: 'ENOENT' });
    } finally {
      proc.stdin.end();
      proc.kill();
    }
  }
  assert.equal(requests.length, 5);
  assert.ok((await readFile(file, 'utf8')).startsWith(prefix));
  console.log('Two independent ephemeral accounts, one request each, no shared auth or project context.');
} finally {
  clearTimeout(timer);
  child.stdin.end();
  child.kill();
  server.close();
  server.closeAllConnections();
}
