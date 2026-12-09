import Darwin
import Foundation

/// A UDP socket on 127.0.0.1 that replies to whoever last sent it a datagram.
final class LoopbackSocket {
  /// Above any datagram WebRTC sends: it keeps to a 1500-byte MTU.
  private static let bufferSize = 2048

  let port: Int

  private let fd: Int32
  private let source: DispatchSourceRead
  // Datagrams arrive on the socket's queue; `send` and `close` come from other threads.
  private let lock = NSLock()
  private var peer: sockaddr_in?
  private var closed = false

  init(onDatagram: @escaping (Data) -> Void) throws {
    let fd = socket(AF_INET, SOCK_DGRAM, IPPROTO_UDP)
    guard fd >= 0 else {
      throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO)
    }

    var address = sockaddr_in()
    address.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
    address.sin_family = sa_family_t(AF_INET)
    address.sin_addr.s_addr = INADDR_LOOPBACK.bigEndian
    var length = socklen_t(MemoryLayout<sockaddr_in>.size)
    let bound = withUnsafeMutablePointer(to: &address) { pointer -> Bool in
      pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) { generic -> Bool in
        guard bind(fd, generic, length) == 0 else {
          return false
        }
        return getsockname(fd, generic, &length) == 0
      }
    }
    guard bound, fcntl(fd, F_SETFL, O_NONBLOCK) == 0 else {
      let code = errno
      Darwin.close(fd)
      throw POSIXError(POSIXErrorCode(rawValue: code) ?? .EIO)
    }

    self.fd = fd
    port = Int(UInt16(bigEndian: address.sin_port))
    source = DispatchSource.makeReadSource(
      fileDescriptor: fd,
      queue: DispatchQueue(label: "live.laplace.eidolon.udp", qos: .userInitiated)
    )

    let buffer = UnsafeMutableRawPointer.allocate(byteCount: Self.bufferSize, alignment: 1)
    source.setEventHandler { [weak self] in
      self?.receive(into: buffer, onDatagram)
    }
    // A dispatch source's descriptor may only be closed once the source is cancelled.
    source.setCancelHandler {
      Darwin.close(fd)
      buffer.deallocate()
    }
    source.resume()
  }

  deinit {
    close()
  }

  private func receive(into buffer: UnsafeMutableRawPointer, _ onDatagram: (Data) -> Void) {
    // One readable event can stand for several queued datagrams.
    while true {
      var from = sockaddr_in()
      var fromLength = socklen_t(MemoryLayout<sockaddr_in>.size)
      let count = withUnsafeMutablePointer(to: &from) { pointer -> Int in
        pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) { generic -> Int in
          recvfrom(fd, buffer, Self.bufferSize, 0, generic, &fromLength)
        }
      }
      guard count >= 0 else {
        // iOS can reclaim a suspended app's sockets (TN2277): every read then fails with ENOTCONN
        // while the source keeps firing.
        if errno != EWOULDBLOCK && errno != EINTR {
          close()
        }
        return
      }
      lock.lock()
      peer = from
      lock.unlock()
      onDatagram(Data(bytes: buffer, count: count))
    }
  }

  func send(_ data: Data) {
    // Held across the send so `close` can't release the descriptor under it.
    lock.lock()
    defer { lock.unlock() }
    guard !closed, var to = peer else {
      return
    }
    let length = socklen_t(MemoryLayout<sockaddr_in>.size)
    data.withUnsafeBytes { bytes in
      withUnsafePointer(to: &to) { pointer in
        pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) { generic in
          // The socket doesn't block: a full buffer drops the datagram, as UDP may.
          _ = sendto(fd, bytes.baseAddress, bytes.count, 0, generic, length)
        }
      }
    }
  }

  func close() {
    lock.lock()
    let wasOpen = !closed
    closed = true
    lock.unlock()
    if wasOpen {
      source.cancel()
    }
  }
}
