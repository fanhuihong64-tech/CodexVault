import type { NetworkHealthSnapshot } from '@shared/types';
import { getSharedResource } from './async-data';

/** Shared network-health cache for the home network card (probe result, trend and user environment state). */
export const networkResource = getSharedResource<NetworkHealthSnapshot>('network-health', () => window.codexvault.networkProbe());
