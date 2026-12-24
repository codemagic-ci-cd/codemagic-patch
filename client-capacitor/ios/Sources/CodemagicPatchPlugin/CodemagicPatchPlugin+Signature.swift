import Capacitor
import Foundation

extension CodemagicPatchPlugin {
    @objc func verifyJwtSignature(_ call: CAPPluginCall) {
        guard let jwt = call.getString("jwt"), !jwt.isEmpty else {
            call.reject("jwt is required", "INVALID_ARGUMENT")
            return
        }
        guard let contentHash = call.getString("contentHash"), !contentHash.isEmpty else {
            call.reject("contentHash is required", "INVALID_ARGUMENT")
            return
        }
        let publicKeyPem = resolvedPublicKeyPem()
        let valid = CodemagicPatchUtil.verifyJwtSignature(jwt: jwt, expectedHash: contentHash, publicKeyPem: publicKeyPem)
        call.resolve(["valid": valid])
    }
}
