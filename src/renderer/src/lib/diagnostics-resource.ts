import type { DiagnosticsSummary } from '@shared/types';
import { getSharedResource } from './async-data';

/** Shared diagnostics cache so overview, settings and the detail modal stay in sync after clear/reload. */
export const diagnosticsResource = getSharedResource<DiagnosticsSummary>('diagnostics', () => window.codexvault.diagnosticsSummary());
