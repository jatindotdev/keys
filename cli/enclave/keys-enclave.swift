// The Keys CLI's Secure Enclave helper (`cli/enclave.ts` runs it). It builds as `Keys`:
// macOS names the Touch ID prompt after the process ("Keys is trying to …").
//
// It holds no state. The key lives only as its `dataRepresentation` in a file the
// CLI names (an encrypted blob only this Mac's Secure Enclave can use), not in the
// keychain. The key is created with `.userPresence`: every use asks for Touch ID or
// the Mac's login password, and it survives fingerprint changes.
//
// Commands (key file path first; output on stdout, errors on stderr):
//   create <key>  Makes the key (no prompt), writes the file at 0600, prints the
//                 public key (SEC1 compressed, base64).
//   public <key>  Prints the public key (no prompt).
//   open <key>    Reads "<encapsulated key> <body>" (base64) from stdin: one age
//                 `p256tag` stanza (HPKE DHKEM P-256, HKDF-SHA256, ChaCha20Poly1305,
//                 info "age-encryption.org/p256tag"). Prompts, then prints the
//                 16-byte age file key (base64). Nothing else is decrypted here.
//
// Exit codes: 0 ok, 1 error, 2 the prompt was cancelled or failed.
import CryptoKit
import Foundation
import LocalAuthentication
import Security

let label = Data("age-encryption.org/p256tag".utf8)
let suite = HPKE.Ciphersuite(kem: .P256_HKDF_SHA256, kdf: .HKDF_SHA256, aead: .chaChaPoly)
let reason = "unlock your vault"

func fail(_ message: String, code: Int32 = 1) -> Never {
  FileHandle.standardError.write(Data("\(message)\n".utf8))
  exit(code)
}

func load(_ path: String, context: LAContext? = nil) throws -> SecureEnclave.P256.KeyAgreement.PrivateKey {
  let blob = try Data(contentsOf: URL(fileURLWithPath: path))
  return try SecureEnclave.P256.KeyAgreement.PrivateKey(dataRepresentation: blob, authenticationContext: context)
}

func create(_ path: String) throws {
  guard SecureEnclave.isAvailable else { fail("This Mac has no Secure Enclave.") }
  if FileManager.default.fileExists(atPath: path) { fail("A key already exists at \(path).") }
  var error: Unmanaged<CFError>?
  guard
    let access = SecAccessControlCreateWithFlags(
      nil, kSecAttrAccessibleWhenUnlockedThisDeviceOnly, [.privateKeyUsage, .userPresence], &error)
  else { fail("Couldn't set up the key's access control.") }
  let key = try SecureEnclave.P256.KeyAgreement.PrivateKey(accessControl: access)
  guard
    FileManager.default.createFile(
      atPath: path, contents: key.dataRepresentation, attributes: [.posixPermissions: 0o600])
  else { fail("Couldn't write \(path).") }
  print(key.publicKey.compressedRepresentation.base64EncodedString())
}

func open(_ path: String) throws {
  guard let line = readLine(strippingNewline: true) else { fail("Expected a stanza on stdin.") }
  let parts = line.split(separator: " ")
  guard parts.count == 2, let enc = Data(base64Encoded: String(parts[0])),
    let body = Data(base64Encoded: String(parts[1]))
  else { fail("Expected \"<encapsulated key> <body>\" in base64.") }
  let context = LAContext()
  context.localizedReason = reason
  let key = try load(path, context: context)
  var recipient = try HPKE.Recipient(privateKey: key, ciphersuite: suite, info: label, encapsulatedKey: enc)
  // The Touch ID or password prompt appears here, on first use of the key.
  let fileKey = try recipient.open(body)
  print(fileKey.base64EncodedString())
}

let args = Array(CommandLine.arguments.dropFirst())
guard args.count == 2 else { fail("usage: Keys create|public|open <key file>") }
do {
  switch args[0] {
  case "create": try create(args[1])
  case "public": print(try load(args[1]).publicKey.compressedRepresentation.base64EncodedString())
  case "open": try open(args[1])
  default: fail("usage: Keys create|public|open <key file>")
  }
} catch let error as LAError {
  fail("Unlock was cancelled or failed (\(error.code.rawValue)).", code: 2)
} catch {
  let ns = error as NSError
  // A cancelled prompt can surface from LocalAuthentication or CryptoTokenKit.
  if ns.domain == LAErrorDomain || ns.domain == "CryptoTokenKit" { fail("Unlock was cancelled or failed (\(ns.code)).", code: 2) }
  fail("Secure Enclave error: \(ns.domain) \(ns.code).")
}
