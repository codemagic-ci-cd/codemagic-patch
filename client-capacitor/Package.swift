// swift-tools-version: 5.9
import Foundation
import PackageDescription

// Resolve the header from the manifest because the compiler interprets relative paths from
// its working directory.
let packageDirectory = URL(fileURLWithPath: #filePath).deletingLastPathComponent().path
let zstdPrefixHeaderPath = "\(packageDirectory)/native/libs/zstd/codemagic_patch_zstd_prefix.h"

let package = Package(
    name: "CodemagicCapacitorPatch",
    platforms: [.iOS(.v15)],
    products: [
        .library(
            name: "CodemagicCapacitorPatch",
            targets: ["CodemagicPatchPlugin"])
    ],
    dependencies: [
        // SwiftPM's `from` stops at the next major version. The plugin supports both
        // Capacitor 7 and 8.
        .package(url: "https://github.com/ionic-team/capacitor-swift-pm.git", "7.0.0"..<"9.0.0")
    ],
    targets: [
        // SwiftPM needs a separate target for the shared C sources. Keep this list in sync
        // with the podspec and android/CMakeLists.txt.
        .target(
            name: "CodemagicPatchNativeLibs",
            path: "native/libs",
            exclude: [
                "zstd/LICENSE",
                "zstd/README.md",
                "zstd/gen_zstd_prefix.sh",
                "hdiffpatch/LICENSE",
                "hdiffpatch/README.md"
            ],
            sources: [
                "hashing/package_hash_v1.c",
                "hashing/sha256.c",
                "artifacts/codemagic_patch_artifacts.c",
                "zstd/lib/common/entropy_common.c",
                "zstd/lib/common/error_private.c",
                "zstd/lib/common/fse_decompress.c",
                "zstd/lib/common/xxhash.c",
                "zstd/lib/common/zstd_common.c",
                "zstd/lib/decompress/huf_decompress.c",
                "zstd/lib/decompress/zstd_ddict.c",
                "zstd/lib/decompress/zstd_decompress.c",
                "zstd/lib/decompress/zstd_decompress_block.c",
                "hdiffpatch/codemagic_patch_hpatch.c",
                "hdiffpatch/file_for_patch.c",
                "hdiffpatch/libHDiffPatch/HPatch/patch.c",
                "hdiffpatch/libHDiffPatch/HDiff/private_diff/limit_mem_diff/adler_roll.c",
                "hdiffpatch/dirDiffPatch/dir_patch/dir_patch.c",
                "hdiffpatch/dirDiffPatch/dir_patch/dir_patch_tools.c",
                "hdiffpatch/dirDiffPatch/dir_patch/new_dir_output.c",
                "hdiffpatch/dirDiffPatch/dir_patch/new_stream.c",
                "hdiffpatch/dirDiffPatch/dir_patch/ref_stream.c",
                "hdiffpatch/dirDiffPatch/dir_patch/res_handle_limit.c"
                // codemagic_patch_hpatch.c includes hpatchz.c directly. Compiling it
                // separately would duplicate symbols.
            ],
            publicHeadersPath: ".",
            cSettings: [
                .headerSearchPath("hashing"),
                .headerSearchPath("artifacts"),
                .headerSearchPath("zstd/lib"),
                .headerSearchPath("zstd/lib/common"),
                .headerSearchPath("zstd/lib/decompress"),
                .headerSearchPath("hdiffpatch"),
                .headerSearchPath("hdiffpatch/libHDiffPatch/HPatch"),
                .define("ZSTD_DISABLE_ASM", to: "1"),
                .define("ZSTD_LIB_DEPRECATED", to: "0"),
                .define("_IS_USED_MULTITHREAD", to: "0"),
                // Prefix vendored symbols to prevent collisions with the host's zstd or
                // xxhash.
                .unsafeFlags(["-include", zstdPrefixHeaderPath])
            ]),
        // SwiftPM requires separate targets for Swift and Objective-C++ sources.
        .target(
            name: "CodemagicPatchObjCBridge",
            dependencies: ["CodemagicPatchNativeLibs"],
            path: "ios/Sources/CodemagicPatchObjCBridge",
            publicHeadersPath: ".",
            cSettings: [
                // A target dependency alone does not add headers to the quoted include
                // search path.
                .headerSearchPath("../../../native/libs/hashing"),
                .headerSearchPath("../../../native/libs/artifacts")
            ]),
        .target(
            name: "CodemagicPatchPlugin",
            dependencies: [
                "CodemagicPatchObjCBridge",
                .product(name: "Capacitor", package: "capacitor-swift-pm"),
                .product(name: "Cordova", package: "capacitor-swift-pm")
            ],
            path: "ios/Sources/CodemagicPatchPlugin")
    ]
)

// Public source distributions omit the XCTest tree.
let testsPath = "ios/Tests/CodemagicPatchPluginTests"
if FileManager.default.fileExists(atPath: "\(packageDirectory)/\(testsPath)") {
    package.targets.append(
        .testTarget(
            name: "CodemagicPatchPluginTests",
            dependencies: ["CodemagicPatchPlugin", "CodemagicPatchObjCBridge"],
            path: testsPath))
}
