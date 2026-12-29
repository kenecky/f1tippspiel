import { CLOUD } from '../config';
import { CloudRepository } from './cloudRepository';
import { LocalRepository } from './localRepository';
import type { Repository } from './repository';

/** Die aktive Datenhaltung: online (Supabase) oder lokal (Testmodus) */
export const repo: Repository & Partial<Pick<CloudRepository, 'saveRace' | 'deleteRace'>> = CLOUD
  ? new CloudRepository()
  : new LocalRepository();
