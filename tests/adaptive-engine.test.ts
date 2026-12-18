import { describe, expect, it } from 'vitest';
import { computeAdaptiveProfile } from '../src/renderer/src/lib/adaptive-engine';

describe('adaptive frame engine', () => {
  it('computes compact, standard and wide profiles with matching density tokens', () => {
    const compact = computeAdaptiveProfile({ width: 900, height: 680 });
    expect(compact).toMatchObject({ layout: 'compact', density: 'compact', sidebarWidth: 204, contentMax: 0, gap: 10, columns: 1, reducedMotion: false });

    const standard = computeAdaptiveProfile({ width: 1280, height: 800 });
    expect(standard).toMatchObject({ layout: 'standard', density: 'regular', sidebarWidth: 232, contentMax: 1240, gap: 14, columns: 2 });

    const wide = computeAdaptiveProfile({ width: 1700, height: 1050, reducedMotion: true });
    expect(wide).toMatchObject({ layout: 'wide', density: 'relaxed', sidebarWidth: 256, contentMax: 1380, gap: 18, columns: 3, reducedMotion: true });
  });

  it('clamps invalid dimensions to safe bounds', () => {
    const tiny = computeAdaptiveProfile({ width: Number.NaN, height: -5 });
    expect(tiny.width).toBeGreaterThanOrEqual(320);
    expect(tiny.height).toBeGreaterThanOrEqual(320);
  });
});
