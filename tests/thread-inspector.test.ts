import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildResumePrompt, readTaskCheckpoint } from '../src/main/vault/thread-inspector';
import { makeTempDir, removeDir } from './helpers';

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map(removeDir));
});

describe('thread-inspector', () => {
  it('reads the latest active thread from state_5.sqlite in read-only mode', async () => {
    const dir = await makeTempDir();
    dirs.push(dir);
    const sqlite = await import('node:sqlite');
    const db = new sqlite.DatabaseSync(join(dir, 'state_5.sqlite'));
    db.exec('CREATE TABLE threads (id TEXT, title TEXT, cwd TEXT, updated_at INTEGER, rollout_path TEXT, archived INTEGER)');
    const insert = db.prepare('INSERT INTO threads VALUES (?, ?, ?, ?, ?, ?)');
    insert.run('thread-old', '旧任务', 'C:\\old', 1767000000, 'sessions/old.jsonl', 0);
    insert.run('thread-new', '重构结算页', 'C:\\work\\billing', 1767500000, 'sessions/new.jsonl', 0);
    insert.run('thread-archived', '归档任务', 'C:\\arch', 1767600000, 'archived/x.jsonl', 1);
    db.close();

    const checkpoint = await readTaskCheckpoint({ codexHome: dir, sessionFiles: 3, archivedFiles: 1 });
    expect(checkpoint.source).toBe('sqlite');
    expect(checkpoint.threadId).toBe('thread-new');
    expect(checkpoint.title).toBe('重构结算页');
    expect(checkpoint.cwd).toBe('C:\\work\\billing');
    expect(checkpoint.updatedAt).toBe(new Date(1767500000 * 1000).toISOString());
    expect(checkpoint.sessionFiles).toBe(3);
    expect(checkpoint.archivedFiles).toBe(1);

    const prompt = buildResumePrompt({ title: checkpoint.title, cwd: checkpoint.cwd, fromName: 'Lin Yue', toName: 'Ops 备用' });
    expect(prompt).toContain('继续上一个任务「重构结算页」');
    expect(prompt).toContain('Ops 备用');
    expect(prompt).toContain('原账户：Lin Yue');
    expect(prompt).toContain('工作目录：C:\\work\\billing');
  });

  it('prefers the newer thread columns (name / recency_at_ms) when the build provides them', async () => {
    const dir = await makeTempDir();
    dirs.push(dir);
    const sqlite = await import('node:sqlite');
    const db = new sqlite.DatabaseSync(join(dir, 'state_5.sqlite'));
    db.exec(
      'CREATE TABLE threads (id TEXT, title TEXT, cwd TEXT, updated_at INTEGER, rollout_path TEXT, archived INTEGER, name TEXT, preview TEXT, updated_at_ms INTEGER, recency_at_ms INTEGER)'
    );
    const insert = db.prepare('INSERT INTO threads VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
    insert.run('thread-old', '旧标题', 'C:\\old', 1767000000, 'sessions/old.jsonl', 0, '旧任务', '旧预览', 1767000000000, 1767000000000);
    insert.run('thread-new', '很长的首条消息\n第二行', 'C:\\work\\billing', 1767500000, 'sessions/new.jsonl', 0, '重构结算页', '预览', 1767500000000, 1767600000000);
    db.close();

    const checkpoint = await readTaskCheckpoint({ codexHome: dir, sessionFiles: 2, archivedFiles: 0 });
    expect(checkpoint.source).toBe('sqlite');
    expect(checkpoint.threadId).toBe('thread-new');
    expect(checkpoint.title).toBe('重构结算页');
    expect(checkpoint.updatedAt).toBe(new Date(1767600000000).toISOString());
  });

  it('falls back to the newest rollout session file when sqlite is unavailable or a dummy file', async () => {
    const dir = await makeTempDir();
    dirs.push(dir);
    const sessions = join(dir, 'sessions', '2026', '12', '17');
    await mkdir(sessions, { recursive: true });
    await writeFile(join(dir, 'state_5.sqlite'), 'not-a-real-db', 'utf8');
    await writeFile(join(sessions, 'rollout-alpha.jsonl'), '{"type":"session_meta"}\n', 'utf8');
    await writeFile(join(sessions, 'rollout-beta.jsonl'), '{"type":"user_message"}\n', 'utf8');

    const checkpoint = await readTaskCheckpoint({ codexHome: dir, sessionFiles: 2, archivedFiles: 0 });
    expect(checkpoint.source).toBe('session_file');
    expect(checkpoint.title).toBe('最近 Codex 会话');
    expect(checkpoint.rolloutPath).toContain('rollout-');
  });

  it('returns an empty checkpoint when no history exists', async () => {
    const dir = await makeTempDir();
    dirs.push(dir);
    const checkpoint = await readTaskCheckpoint({ codexHome: dir, sessionFiles: 0, archivedFiles: 0 });
    expect(checkpoint).toEqual({ title: '', source: 'none', sessionFiles: 0, archivedFiles: 0 });
  });

  it('normalizes Windows extended-length cwd paths from new Codex databases', async () => {
    const dir = await makeTempDir();
    dirs.push(dir);
    const sqlite = await import('node:sqlite');
    const db = new sqlite.DatabaseSync(join(dir, 'state_5.sqlite'));
    db.exec('CREATE TABLE threads (id TEXT, title TEXT, cwd TEXT, updated_at INTEGER, rollout_path TEXT, archived INTEGER)');
    db.prepare('INSERT INTO threads VALUES (?, ?, ?, ?, ?, ?)').run(
      'thread-ext',
      '扩展路径',
      '\\\\?\\E:\\GitHub\\CodexVault',
      1767600000,
      'sessions/ext.jsonl',
      0
    );
    db.close();
    const checkpoint = await readTaskCheckpoint({ codexHome: dir, sessionFiles: 1, archivedFiles: 0 });
    expect(checkpoint.cwd).toBe('E:\\GitHub\\CodexVault');
  });
});
