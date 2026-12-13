import baked from './modelCatalog.json';
import snapshot from '../../docs/model-catalog.json';
import { mergeCatalogModels, parseModelCatalog, type ModelCatalog } from './modelCatalogPayload';

/** Merge the checked-in snapshot at startup without reading a remote catalog or an old cache. */
const current = parseModelCatalog(snapshot);
const providers: ModelCatalog['providers'] = { ...baked.providers };
for (const [name, models] of Object.entries(current?.providers ?? {})) {
  providers[name] = mergeCatalogModels(providers[name] ?? [], models);
}

export const bundledModelCatalog: ModelCatalog = { version: baked.version, providers };
