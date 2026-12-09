import CryptoKit
import Foundation
import UserNotifications

/// Opens a sealed notice before the system shows it. The computer seals each one under a key only
/// this phone holds (apps/bot/src/local/push/seal.ts), so what APNs carries beside it says "New
/// activity" and nothing more; that stays on screen when no key here opens the notice.
final class NotificationService: UNNotificationServiceExtension {
  /// src/lib/push/keys.ios.ts writes the keys under this group and name, a paired computer each.
  private static let group = "group.live.laplace.eidolon.mobile"
  private static let keysName = "pushKeys"
  private static let additionalData = Data("eidolon-push-v1".utf8)

  private var deliver: ((UNNotificationContent) -> Void)?
  private var content: UNMutableNotificationContent?

  override func didReceive(
    _ request: UNNotificationRequest,
    withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void
  ) {
    guard let content = request.content.mutableCopy() as? UNMutableNotificationContent else {
      contentHandler(request.content)
      return
    }
    deliver = contentHandler
    self.content = content
    if let sealed = content.userInfo["e"] as? String, let (host, notice) = Self.open(sealed) {
      Self.fill(content, host: host, notice: notice)
    }
    contentHandler(content)
  }

  override func serviceExtensionTimeWillExpire() {
    if let deliver, let content {
      deliver(content)
    }
  }

  private static func keys() -> [String: String] {
    guard
      let text = UserDefaults(suiteName: group)?.string(forKey: keysName),
      let keys = try? JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: String]
    else {
      return [:]
    }
    return keys
  }

  /// The notice and the computer whose key opened it. `sealed` is base64 of nonce, ciphertext and
  /// tag in that order, which is CryptoKit's combined form.
  private static func open(_ sealed: String) -> (String, [String: Any])? {
    guard
      let data = Data(base64Encoded: sealed),
      let box = try? AES.GCM.SealedBox(combined: data)
    else {
      return nil
    }
    for (host, keyText) in keys() {
      guard
        let key = Data(base64Encoded: keyText), key.count == 32,
        let plain = try? AES.GCM.open(
          box, using: SymmetricKey(data: key), authenticating: additionalData),
        let notice = try? JSONSerialization.jsonObject(with: plain) as? [String: Any]
      else {
        continue
      }
      return (host, notice)
    }
    return nil
  }

  private static func fill(
    _ content: UNMutableNotificationContent, host: String, notice: [String: Any]
  ) {
    guard
      let title = notice["title"] as? String,
      let body = notice["body"] as? String,
      let kind = notice["kind"] as? String
    else {
      return
    }
    // Where a tap leads (src/lib/push/respond.ts reads it back).
    var target: [String: Any] = ["host": host, "kind": kind]
    let chat = notice["chat"] as? String
    let task = notice["task"] as? String
    if let chat { target["chat"] = chat }
    if let task { target["task"] = task }
    guard let subject = kind == "message" ? chat : kind == "task" ? task : nil else {
      return
    }
    content.title = title
    content.body = body
    // A chat's notices stack as one conversation.
    content.threadIdentifier = "\(host):\(subject)"
    content.userInfo["eidolon"] = target
  }
}
