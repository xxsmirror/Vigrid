import { resolveAssetUrl, type AssetEntry } from './assetManifest';

/**
 * 热插拔资产降级决策（纯 TS，零 PixiJS / DOM 依赖，可直接单测）。
 *
 * 外部 PNG 缺失 / 404 / 加载超时 / 解码失败时一律静默降级到程序占位贴图，
 * 永不把异常抛给舞台启动流程。
 */

export type AssetSourceKind = 'external' | 'placeholder';

export interface AssetLoadResult<T> {
  readonly entry: AssetEntry;
  readonly url: string;
  readonly value: T;
  readonly source: AssetSourceKind;
}

export interface AssetFallbackStrategy<T> {
  /** 尝试加载外部 PNG；缺失/失败时返回 null（也可直接抛错，由本函数吞掉）。 */
  readonly tryLoad: (url: string, entry: AssetEntry) => Promise<T | null>;
  /** 外部资产不可用时生成同风格程序占位资源。 */
  readonly createPlaceholder: (entry: AssetEntry) => T;
}

/**
 * 解析单个资产：先尝试外部 PNG，失败（返回 null 或抛错）则自动降级占位。
 * 占位创建本身是确定性代码，若其抛错（例如运行环境缺少 Canvas）会继续上抛，
 * 以便测试/开发期尽早暴露环境问题。
 */
export async function resolveAssetWithFallback<T>(
  entry: AssetEntry,
  basePath: string,
  strategy: AssetFallbackStrategy<T>,
): Promise<AssetLoadResult<T>> {
  const url = resolveAssetUrl(entry, basePath);
  let loaded: T | null = null;
  try {
    loaded = await strategy.tryLoad(url, entry);
  } catch {
    loaded = null;
  }
  if (loaded !== null && loaded !== undefined) {
    return { entry, url, value: loaded, source: 'external' };
  }
  return {
    entry,
    url,
    value: strategy.createPlaceholder(entry),
    source: 'placeholder',
  };
}
