export type AdaptiveLayout = 'compact' | 'standard' | 'wide';
export type AdaptiveDensity = 'compact' | 'regular' | 'relaxed';

export interface AdaptiveProfile {
  layout: AdaptiveLayout;
  density: AdaptiveDensity;
  width: number;
  height: number;
  sidebarWidth: number;
  contentMax: number;
  gap: number;
  columns: number;
  reducedMotion: boolean;
}

export function computeAdaptiveProfile(input: { width: number; height: number; reducedMotion?: boolean }): AdaptiveProfile {
  const width = Math.max(320, Math.round(Number.isFinite(input.width) ? input.width : 1280));
  const height = Math.max(320, Math.round(Number.isFinite(input.height) ? input.height : 800));
  const layout: AdaptiveLayout = width < 1080 ? 'compact' : width >= 1560 ? 'wide' : 'standard';
  const density: AdaptiveDensity =
    width < 1080 || height < 700 ? 'compact' : height >= 1000 && width >= 1400 ? 'relaxed' : 'regular';
  const sidebarWidth = layout === 'compact' ? 204 : layout === 'wide' ? 256 : 232;
  const contentMax = layout === 'compact' ? 0 : layout === 'wide' ? 1380 : 1240;
  const gap = density === 'compact' ? 10 : density === 'relaxed' ? 18 : 14;
  const columns = layout === 'compact' ? 1 : layout === 'wide' ? 3 : 2;
  return { layout, density, width, height, sidebarWidth, contentMax, gap, columns, reducedMotion: Boolean(input.reducedMotion) };
}

/**
 * Adaptive frame engine: observes viewport size, DPR and reduced-motion preferences and publishes
 * layout/density tokens as data attributes + CSS custom properties so the UI adapts without re-mounting.
 */
export class AdaptiveEngine {
  private profile: AdaptiveProfile | null = null;
  private resizeHandler: (() => void) | null = null;
  private mediaQuery: MediaQueryList | null = null;
  private observer: ResizeObserver | null = null;
  private readonly onChange?: (profile: AdaptiveProfile) => void;

  constructor(options: { onChange?: (profile: AdaptiveProfile) => void } = {}) {
    this.onChange = options.onChange;
  }

  getProfile(): AdaptiveProfile | null {
    return this.profile;
  }

  start(): void {
    if (typeof window === 'undefined' || typeof document === 'undefined' || this.resizeHandler) return;
    let scheduled = false;
    this.resizeHandler = () => {
      if (scheduled) return;
      scheduled = true;
      const run = (): void => {
        scheduled = false;
        this.apply();
      };
      if (typeof window.requestAnimationFrame === 'function') window.requestAnimationFrame(run);
      else window.setTimeout(run, 16);
    };
    window.addEventListener('resize', this.resizeHandler, { passive: true });
    if (typeof MediaQueryList !== 'undefined') {
      try {
        this.mediaQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
        this.mediaQuery.addEventListener?.('change', this.resizeHandler);
      } catch {
        this.mediaQuery = null;
      }
    }
    if (typeof ResizeObserver !== 'undefined') {
      try {
        this.observer = new ResizeObserver(() => this.resizeHandler?.());
        this.observer.observe(document.documentElement);
      } catch {
        this.observer = null;
      }
    }
    this.apply();
  }

  stop(): void {
    const handler = this.resizeHandler;
    if (handler) {
      window.removeEventListener('resize', handler);
      try {
        this.mediaQuery?.removeEventListener?.('change', handler as EventListener);
      } catch {
        // ignore
      }
    }
    this.observer?.disconnect();
    this.observer = null;
    this.mediaQuery = null;
    this.resizeHandler = null;
  }

  private apply(): void {
    const reducedMotion = Boolean(this.mediaQuery?.matches);
    const profile = computeAdaptiveProfile({ width: window.innerWidth, height: window.innerHeight, reducedMotion });
    this.profile = profile;
    const root = document.documentElement;
    root.dataset.layout = profile.layout;
    root.dataset.density = profile.density;
    root.dataset.reducedMotion = profile.reducedMotion ? 'true' : 'false';
    root.style.setProperty('--adaptive-sidebar', profile.sidebarWidth + 'px');
    root.style.setProperty('--adaptive-content-max', profile.contentMax > 0 ? profile.contentMax + 'px' : '100%');
    root.style.setProperty('--adaptive-gap', profile.gap + 'px');
    root.style.setProperty('--adaptive-columns', String(profile.columns));
    this.onChange?.(profile);
  }
}
