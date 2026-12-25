import { describe, expect, it } from 'vitest';
import { summarizeReconnect } from '../src/main/codex/logs/reconnect';

const durableLines = [
  '2026-12-21T02:00:00.000Z info [AppServerConnection] app_server_connection.state_changed cause=post_initialize_connection_state hostId=durable initialized=true next=connected previous=connecting',
  '2026-12-21T02:00:05.000Z error [AppServerConnection] app_server_connection.websocket_error connectionId=2 errorCode=ECONNRESET hostKind=durable message="Client network socket disconnected before secure TLS connection was established" transport=websocket',
  '2026-12-21T02:00:05.100Z warning [AppServerConnection] app_server_connection.connection_failed_before_ready hostId=durable errorMessage="Client network socket disconnected before secure TLS connection was established"',
  '2026-12-21T02:00:05.200Z info [AppServerConnection] app_server_connection.reconnect_scheduled baseDelayMs=1000 delayMs=1348 hostId=durable reconnectAttempt=1',
  '2026-12-21T02:00:10.000Z error [AppServerConnection] app_server_connection.websocket_error connectionId=3 errorCode=ECONNRESET hostKind=durable message="Client network socket disconnected before secure TLS connection was established" transport=websocket',
  '2026-12-21T02:00:10.200Z info [AppServerConnection] app_server_connection.reconnect_scheduled baseDelayMs=2000 delayMs=3560 hostId=durable reconnectAttempt=2'
];

describe('codex reconnect telemetry', () => {
  it('keeps the durable app-server reconnect behaviour', () => {
    const summary = summarizeReconnect(durableLines);
    expect(summary.count).toBe(2);
    expect(summary.active).toBe(true);
    expect(summary.lastAt).toBe('2026-12-21T02:00:10.200Z');
    expect(summary.lastMessage).toContain('Client network socket disconnected');
    expect(summary.lastConnectedAt).toBe('2026-12-21T02:00:00.000Z');
  });

  it('falls back to desktop pubsub telemetry when no durable markers exist', () => {
    const lines = [
      '2026-12-24T10:32:24.718Z warning [electron-message-handler] chatgpt_pubsub_transport_closed rendererWebContentsId=1',
      '2026-12-24T10:32:24.720Z info [electron-message-handler] chatgpt_pubsub_reconnect_scheduled delayMs=3542 retryCount=0',
      '2026-12-24T10:32:30.000Z warning [electron-message-handler] chatgpt_pubsub_transport_closed rendererWebContentsId=1',
      '2026-12-24T10:32:30.100Z info [electron-message-handler] chatgpt_pubsub_reconnect_scheduled delayMs=1000 retryCount=1',
      '2026-12-24T10:32:35.000Z info [electron-message-handler] chatgpt_pubsub_topic_subscribed catchupCount=0 recovered=false'
    ];
    const summary = summarizeReconnect(lines);
    expect(summary.count).toBe(2);
    expect(summary.active).toBe(false);
    expect(summary.lastAt).toBe('2026-12-24T10:32:30.100Z');
    expect(summary.lastConnectedAt).toBe('2026-12-24T10:32:35.000Z');
  });

  it('prefers durable telemetry over pubsub and honors the baseline', () => {
    const mixed = [
      ...durableLines,
      '2026-12-21T02:00:12.000Z info [electron-message-handler] chatgpt_pubsub_reconnect_scheduled delayMs=1000 retryCount=0',
      '2026-12-21T02:00:12.100Z warning [electron-message-handler] chatgpt_pubsub_transport_closed rendererWebContentsId=1'
    ];
    expect(summarizeReconnect(mixed).count).toBe(2);
    const sinceMs = Date.parse('2026-12-21T02:00:06.000Z');
    const afterBaseline = summarizeReconnect(durableLines, sinceMs);
    expect(afterBaseline.count).toBe(1);
    expect(afterBaseline.active).toBe(true);
    expect(afterBaseline.lastConnectedAt).toBeUndefined();
    expect(summarizeReconnect(durableLines, Date.parse('2026-12-21T03:00:00.000Z'))).toEqual({ count: 0, active: false });
  });
});
