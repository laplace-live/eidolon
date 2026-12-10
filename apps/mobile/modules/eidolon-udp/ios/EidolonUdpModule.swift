import ExpoModulesCore

public final class EidolonUdpModule: Module {
  // `open` runs on the async function queue, `send` and `close` on the JS thread.
  private let lock = NSLock()
  private var sockets: [Int: LoopbackSocket] = [:]
  private var lastId = 0

  public func definition() -> ModuleDefinition {
    Name("EidolonUdp")

    Events("datagram")

    AsyncFunction("open") { () -> [String: Int] in
      try self.open()
    }

    Function("send") { (id: Int, data: Data) in
      let socket = self.lock.withLock { self.sockets[id] }
      socket?.send(data)
    }

    Function("close") { (id: Int) in
      let socket = self.lock.withLock { self.sockets.removeValue(forKey: id) }
      socket?.close()
    }

    OnDestroy {
      self.lock.withLock {
        self.sockets.values.forEach { $0.close() }
        self.sockets.removeAll()
      }
    }
  }

  private func open() throws -> [String: Int] {
    let id = lock.withLock { () -> Int in
      lastId += 1
      return lastId
    }
    let socket = try LoopbackSocket { [weak self] data in
      self?.sendEvent("datagram", ["id": id, "data": data])
    }
    lock.withLock {
      sockets[id] = socket
    }
    return ["id": id, "port": socket.port]
  }
}
