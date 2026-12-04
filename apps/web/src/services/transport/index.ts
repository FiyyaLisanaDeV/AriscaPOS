import { isTauriRuntime } from '../hardware/scanner';
import { tauriTransport } from './tauriTransport';
import type { PosTransport } from './types';
import { webOfflineTransport } from './webOfflineTransport';

export const posApi: PosTransport = isTauriRuntime() ? tauriTransport : webOfflineTransport;
export type { PosTransport };
