import { logCenter } from '../diagnostics/logCenter';
import { isTauriRuntime } from '../hardware/scanner';
import { tauriTransport } from './tauriTransport';
import type { PosTransport } from './types';
import { webOfflineTransport } from './webOfflineTransport';

const baseTransport: PosTransport = isTauriRuntime() ? tauriTransport : webOfflineTransport;
export const posApi: PosTransport = logCenter.createInstrumentedTransport(baseTransport);
export type { PosTransport };
