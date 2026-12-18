import { useCallback, useEffect, useRef, useState } from 'react';
import type { LoginPhase, LoginResult, LoginStartInput, LoginStepKey } from '@shared/types';

interface UseLoginFlowOptions {
  onSuccess: (result: LoginResult) => void;
  onCancelled?: () => void;
}

export interface LoginFlowState {
  phase: LoginPhase | '';
  step?: LoginStepKey;
  message: string;
  busy: boolean;
  error: string | null;
  start: (input: LoginStartInput) => Promise<void>;
  cancel: () => Promise<void>;
  reset: () => void;
}

export function useLoginFlow(options: UseLoginFlowOptions): LoginFlowState {
  const [phase, setPhase] = useState<LoginPhase | ''>('');
  const [step, setStep] = useState<LoginStepKey | undefined>(undefined);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const busyRef = useRef(false);
  const onSuccessRef = useRef(options.onSuccess);
  const onCancelledRef = useRef(options.onCancelled);
  onSuccessRef.current = options.onSuccess;
  onCancelledRef.current = options.onCancelled;

  useEffect(() => {
    const off = window.codexvault.onLoginProgress((event) => {
      if (!busyRef.current) return;
      setPhase(event.phase);
      setStep(event.step);
      setMessage(event.message ?? '');
    });
    return off;
  }, []);

  useEffect(() => {
    return () => {
      if (busyRef.current) void window.codexvault.cancelLogin().catch(() => undefined);
    };
  }, []);

  const reset = useCallback((): void => {
    setPhase('');
    setStep(undefined);
    setMessage('');
    setError(null);
  }, []);

  const start = useCallback(async (input: LoginStartInput): Promise<void> => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    setPhase('launch');
    setStep('launch');
    setMessage('');
    try {
      const result = await window.codexvault.startLogin(input);
      if (!result.ok) {
        if (result.error.includes('取消')) {
          setPhase('');
          setStep(undefined);
          setMessage('');
          onCancelledRef.current?.();
        } else {
          setPhase('failed');
          setMessage('');
          setError(result.error);
        }
        return;
      }
      setPhase('done');
      setStep('exchange');
      setMessage('');
      onSuccessRef.current(result.data);
    } catch (err) {
      setPhase('failed');
      setError(err instanceof Error ? err.message : '登录失败，请重试。');
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }, []);

  const cancel = useCallback(async (): Promise<void> => {
    if (busyRef.current) await window.codexvault.cancelLogin().catch(() => undefined);
  }, []);

  return { phase, step, message, busy, error, start, cancel, reset };
}
