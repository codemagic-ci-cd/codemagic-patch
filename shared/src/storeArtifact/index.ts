// `@codemagic/patch-shared/store-artifact`: the build-metadata parser, the
// store-artifact reader and its embedded-tree extraction (specs/build-metadata.md
// §3, §4.3, §7). Node only; the package root entry, which the dashboard bundles,
// does not include it.

export * from "../buildMetadata";
export { StoreArtifactError, type StoreArtifactErrorCode } from "./errors";
export {
  readStoreArtifact,
  readStoreArtifactWithEmbeddedTree,
  STORE_ARTIFACT_LIMITS,
  type EmbeddedTreeFile,
  type StoreArtifactKind,
  type StoreArtifactMetadata,
  type StoreArtifactOptions,
  type StoreArtifactPlatform,
  type StoreArtifactWithEmbeddedTree,
} from "./reader";
