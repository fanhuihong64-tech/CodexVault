export interface AsyncState<T> {
  data?: T;
  loading: boolean;
  refreshing: boolean;
  error?: string;
  updatedAt?: string;
}

/**
 * Stale-while-revalidate resource: keeps the previous value rendered while refreshing,
 * de-duplicates in-flight loads and ignores stale responses through a generation counter.
 */
export class AsyncResource<T> {
  private state: AsyncState<T>;
  private readonly listeners = new Set<(state: AsyncState<T>) => void>();
  private generation = 0;
  private inFlight: Promise<T | undefined> | null = null;

  constructor(private readonly loader: () => Promise<T>, initialData?: T) {
    this.state = { data: initialData, loading: false, refreshing: false };
  }

  getState(): AsyncState<T> {
    return this.state;
  }

  subscribe(listener: (state: AsyncState<T>) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private set(patch: Partial<AsyncState<T>>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener(this.state);
  }

  load(): Promise<T | undefined> {
    if (this.inFlight) return this.inFlight;
    const generation = ++this.generation;
    const hasData = this.state.data !== undefined;
    this.set({ loading: !hasData, refreshing: hasData, error: undefined });
    const task = (async () => {
      try {
        const data = await this.loader();
        if (generation !== this.generation) return this.state.data;
        this.set({ data, loading: false, refreshing: false, updatedAt: new Date().toISOString() });
        return data;
      } catch (err) {
        if (generation !== this.generation) return this.state.data;
        this.set({ loading: false, refreshing: false, error: err instanceof Error ? err.message : '加载失败' });
        return this.state.data;
      }
    })();
    this.inFlight = task;
    void task.finally(() => {
      if (this.inFlight === task) this.inFlight = null;
    });
    return task;
  }

  setData(data: T): void {
    this.generation += 1;
    this.inFlight = null;
    this.set({ data, loading: false, refreshing: false, error: undefined, updatedAt: new Date().toISOString() });
  }

  invalidate(): void {
    this.generation += 1;
    this.inFlight = null;
  }
}

const sharedResources = new Map<string, AsyncResource<unknown>>();

export function getSharedResource<T>(key: string, loader: () => Promise<T>): AsyncResource<T> {
  let resource = sharedResources.get(key);
  if (!resource) {
    resource = new AsyncResource<T>(loader) as AsyncResource<unknown>;
    sharedResources.set(key, resource);
  }
  return resource as AsyncResource<T>;
}

export interface ProgressiveRound {
  id: string;
  run: () => Promise<unknown>;
}

export interface ProgressiveProgress {
  round: number;
  total: number;
  activeId?: string;
  completed: string[];
  errors: string[];
}

/** Multi-round seamless loader: runs progressive rounds in order and reports progress without blocking the UI. */
export class ProgressiveLoader {
  private generation = 0;
  private running = false;

  constructor(private readonly rounds: ProgressiveRound[]) {}

  get isRunning(): boolean {
    return this.running;
  }

  cancel(): void {
    this.generation += 1;
    this.running = false;
  }

  async run(onProgress?: (progress: ProgressiveProgress) => void): Promise<ProgressiveProgress> {
    const generation = ++this.generation;
    this.running = true;
    const progress: ProgressiveProgress = { round: 0, total: this.rounds.length, completed: [], errors: [] };
    const emit = (): void => {
      onProgress?.({ ...progress, completed: [...progress.completed], errors: [...progress.errors] });
    };
    for (let index = 0; index < this.rounds.length; index += 1) {
      if (generation !== this.generation) break;
      const round = this.rounds[index];
      progress.round = index + 1;
      progress.activeId = round.id;
      emit();
      try {
        await round.run();
        progress.completed.push(round.id);
      } catch (err) {
        progress.errors.push(round.id + ': ' + (err instanceof Error ? err.message : String(err)));
      }
    }
    this.running = false;
    progress.activeId = undefined;
    emit();
    return { ...progress, completed: [...progress.completed], errors: [...progress.errors] };
  }
}
